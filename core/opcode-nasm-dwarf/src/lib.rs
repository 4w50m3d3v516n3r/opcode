//! Source-level debug info for NASM on Win64/Win32 (ADR-010, option 1).
//!
//! NASM cannot emit DWARF for `win64`/`win32` objects, only CodeView
//! (`-g -F cv8`), which GDB does not read. This crate converts NASM's
//! CodeView line tables into DWARF inside the same COFF object, so GDB gets
//! file/line information for the real NASM output. The CodeView sections are
//! marked `IMAGE_SCN_LNK_REMOVE` so the linker drops them.

pub mod coff;
pub mod cv8;
pub mod dwarf;

use coff::{Coff, Error, SCN_DEBUG, SCN_LNK_REMOVE};
use dwarf::Target;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// DWARF added: number of line rows and files.
    Converted { rows: usize, files: usize },
    /// No CodeView line info (assembled without `-g -F cv8`): unchanged.
    NoLineInfo,
    /// Already has `.debug_line`: unchanged (safe to run twice).
    AlreadyConverted,
}

/// Convert an object in memory. Returns the new bytes (if changed).
pub fn convert(bytes: &[u8]) -> Result<(Option<Vec<u8>>, Outcome), Error> {
    let mut coff = Coff::parse(bytes)?;
    if coff.section(".debug_line").is_some() {
        return Ok((None, Outcome::AlreadyConverted));
    }
    let Some(lines) = cv8::read(&coff)? else {
        return Ok((None, Outcome::NoLineInfo));
    };
    let rows: usize = lines.tables.iter().map(|t| t.rows.len()).sum();
    if rows == 0 {
        return Ok((None, Outcome::NoLineInfo));
    }
    let machine = coff.machine;
    let functions = functions(&coff, &lines);
    let s = dwarf::build(&lines, &functions, machine);
    // Section symbols are created in this order; SECRELs refer to them.
    let base = coff.symbol_count();
    let abbrev_sym = base;
    let line_sym = base + 2;
    let ranges_sym = base + 6;
    let symbol_of = |t: Target| match t {
        Target::Symbol(i) => i,
        Target::Abbrev => abbrev_sym,
        Target::Line => line_sym,
        Target::Ranges => ranges_sym,
    };
    let a = coff.add_section(".debug_abbrev", s.abbrev.data, vec![], SCN_DEBUG);
    debug_assert_eq!(a, abbrev_sym);
    let line_relocs = dwarf::resolve(&s.line.relocs, machine, symbol_of);
    let l = coff.add_section(".debug_line", s.line.data, line_relocs, SCN_DEBUG);
    debug_assert_eq!(l, line_sym);
    let info_relocs = dwarf::resolve(&s.info.relocs, machine, symbol_of);
    let i = coff.add_section(".debug_info", s.info.data, info_relocs, SCN_DEBUG);
    debug_assert_eq!(i, base + 4);
    if let Some(r) = s.ranges {
        let relocs = dwarf::resolve(&r.relocs, machine, symbol_of);
        let rs = coff.add_section(".debug_ranges", r.data, relocs, SCN_DEBUG);
        debug_assert_eq!(rs, ranges_sym);
    }
    for sec in &mut coff.sections {
        if sec.name == ".debug$S" || sec.name == ".debug$T" {
            sec.characteristics |= SCN_LNK_REMOVE;
        }
    }
    let files = lines.files.len();
    Ok((Some(coff.write()?), Outcome::Converted { rows, files }))
}

/// Code labels inside the line tables' ranges, each spanning to the next
/// label (or the end of the code): functions for the debugger.
fn functions(coff: &Coff, lines: &cv8::LineTables) -> Vec<dwarf::Function> {
    let x86 = coff.machine == coff::MACHINE_I386;
    let mut out = vec![];
    for t in &lines.tables {
        let Some(anchor) = coff.symbol_at(t.symbol) else {
            continue;
        };
        let section = anchor.section_number();
        let start = anchor.value() + t.base;
        let end = start + t.size;
        let mut labels: Vec<(u32, u32, String, bool)> = coff
            .indexed_symbols()
            .filter(|(_, s)| {
                s.section_number() == section
                    && s.aux.is_empty()
                    && matches!(s.storage_class(), 2 | 3)
                    && (start..end).contains(&s.value())
            })
            .map(|(i, s)| (s.value(), i, coff.symbol_name(s), s.storage_class() == 2))
            .filter(|(_, _, name, _)| !name.starts_with('.') && !name.starts_with("..@"))
            .collect();
        labels.sort_by_key(|l| l.0);
        // NASM writes local labels (`.loop` after `sum:`) as `sum.loop`: they
        // belong to their function and must not split it.
        let names: Vec<String> = labels.iter().map(|l| l.2.clone()).collect();
        labels.retain(|l| {
            !l.2.split_once('.')
                .is_some_and(|(parent, _)| names.iter().any(|n| n == parent))
        });
        labels.dedup_by_key(|l| l.0); // several labels at one address: the first names it
        for (k, (value, index, name, external)) in labels.iter().enumerate() {
            let next = labels.get(k + 1).map(|l| l.0).unwrap_or(end);
            let name = if x86 {
                name.strip_prefix('_').unwrap_or(name)
            } else {
                name.as_str()
            };
            out.push(dwarf::Function {
                name: name.to_string(),
                symbol: *index,
                size: next - value,
                external: *external,
            });
        }
    }
    out
}

/// Convert an object file in place (or into `out`).
pub fn convert_file(
    path: &std::path::Path,
    out: Option<&std::path::Path>,
) -> Result<Outcome, Error> {
    let bytes = std::fs::read(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
    let (new, outcome) = convert(&bytes)?;
    let target = out.unwrap_or(path);
    match new {
        Some(b) => std::fs::write(target, b),
        None if out.is_some() => std::fs::write(target, &bytes),
        None => Ok(()),
    }
    .map_err(|e| Error(format!("{}: {e}", target.display())))?;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_coff_and_passes_objects_without_line_info() {
        assert!(convert(b"\x7fELF....................").is_err());
        // A minimal x64 COFF object with no sections and no symbols.
        let mut obj = vec![0u8; 20];
        obj[0..2].copy_from_slice(&coff::MACHINE_AMD64.to_le_bytes());
        let (new, outcome) = convert(&obj).unwrap();
        assert!(new.is_none());
        assert_eq!(outcome, Outcome::NoLineInfo);
    }

    #[test]
    fn coff_round_trips() {
        let mut c = Coff {
            machine: coff::MACHINE_AMD64,
            timestamp: 7,
            characteristics: 0,
            sections: vec![],
            symbols: vec![],
            strings: vec![],
        };
        let sym = c.add_section(".text", vec![0xc3], vec![], 0x6050_0020);
        let long = c.add_section(
            ".debug_line",
            vec![1, 2, 3],
            vec![coff::Reloc {
                offset: 0,
                symbol: sym,
                kind: 1,
            }],
            SCN_DEBUG,
        );
        assert_eq!((sym, long), (0, 2));
        let bytes = c.write().unwrap();
        let back = Coff::parse(&bytes).unwrap();
        assert_eq!(back.sections.len(), 2);
        assert_eq!(back.sections[1].name, ".debug_line");
        assert_eq!(back.sections[1].data.as_deref(), Some(&[1u8, 2, 3][..]));
        assert_eq!(back.sections[1].relocs, c.sections[1].relocs);
        assert_eq!(back.symbol_count(), 4);
        assert_eq!(back.symbol_at(2).unwrap().section_number(), 2);
        assert_eq!(back.write().unwrap(), bytes, "stable");
    }
}
