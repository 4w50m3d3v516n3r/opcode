//! Reads the line tables NASM writes with `-g -F cv8` (CodeView C13 in
//! `.debug$S`): file names, and (section offset → file, line) rows per code
//! section. NASM resolves `%include` and macro expansion itself, so these
//! rows are exact.

use crate::coff::{Coff, Error};

const SIGNATURE_C13: u32 = 4;
const SUBSECTION_LINES: u32 = 0xF2;
const SUBSECTION_STRINGS: u32 = 0xF3;
const SUBSECTION_FILES: u32 = 0xF4;
const RELOC_SECREL: u16 = 0x000B;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    /// Offset from the start of the line table (`LineTable::base`).
    pub offset: u32,
    /// Index into `LineTables::files`.
    pub file: usize,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineTable {
    /// Symbol the addresses are relative to (from NASM's SECREL relocation).
    pub symbol: u32,
    /// Offset of the first byte relative to `symbol` (the in-place addend).
    pub base: u32,
    /// Bytes covered.
    pub size: u32,
    /// Sorted by offset.
    pub rows: Vec<Row>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LineTables {
    pub files: Vec<String>,
    pub tables: Vec<LineTable>,
}

fn u16_at(b: &[u8], o: usize) -> Result<u16, Error> {
    b.get(o..o + 2)
        .map(|s| u16::from_le_bytes([s[0], s[1]]))
        .ok_or_else(|| Error(format!(".debug$S truncated at {o:#x}")))
}

fn u32_at(b: &[u8], o: usize) -> Result<u32, Error> {
    b.get(o..o + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| Error(format!(".debug$S truncated at {o:#x}")))
}

/// `None` when the object has no CodeView line information.
pub fn read(coff: &Coff) -> Result<Option<LineTables>, Error> {
    let Some(sec) = coff.section(".debug$S") else {
        return Ok(None);
    };
    let Some(b) = sec.data.as_deref() else {
        return Ok(None);
    };
    if u32_at(b, 0)? != SIGNATURE_C13 {
        return Err(Error("unsupported CodeView signature in .debug$S".into()));
    }
    // First pass: string table and file checksums.
    let mut strings: &[u8] = &[];
    let mut files_at: Vec<(u32, u32)> = vec![]; // (offset in F4, name offset in F3)
    let mut lines_at = vec![];
    let mut pos = 4;
    while pos + 8 <= b.len() {
        let kind = u32_at(b, pos)?;
        let len = u32_at(b, pos + 4)? as usize;
        let body = pos + 8;
        let end = body + len;
        if end > b.len() {
            return Err(Error(".debug$S subsection runs past the end".into()));
        }
        match kind {
            SUBSECTION_STRINGS => strings = &b[body..end],
            SUBSECTION_FILES => {
                let mut o = body;
                while o + 6 <= end {
                    let name = u32_at(b, o)?;
                    let cb = b[o + 4] as usize;
                    files_at.push(((o - body) as u32, name));
                    o = (o + 6 + cb + 3) & !3;
                }
            }
            SUBSECTION_LINES => lines_at.push((body, end)),
            _ => {}
        }
        pos = (end + 3) & !3;
    }
    let name_of = |off: u32| -> String {
        let s = strings.get(off as usize..).unwrap_or(&[]);
        let e = s.iter().position(|&c| c == 0).unwrap_or(s.len());
        String::from_utf8_lossy(&s[..e]).into_owned()
    };
    let mut out = LineTables::default();
    let file_index = |f4_offset: u32, out: &mut LineTables| -> Result<usize, Error> {
        let name_off = files_at
            .iter()
            .find(|(o, _)| *o == f4_offset)
            .map(|(_, n)| *n)
            .ok_or_else(|| {
                Error(format!(
                    "line block refers to unknown file entry {f4_offset}"
                ))
            })?;
        let name = name_of(name_off);
        Ok(match out.files.iter().position(|f| *f == name) {
            Some(i) => i,
            None => {
                out.files.push(name);
                out.files.len() - 1
            }
        })
    };
    for (body, end) in lines_at {
        let off_con = u32_at(b, body)?;
        let flags = u16_at(b, body + 6)?;
        let size = u32_at(b, body + 8)?;
        let reloc = sec
            .relocs
            .iter()
            .find(|r| r.offset as usize == body && r.kind == RELOC_SECREL)
            .ok_or_else(|| Error("line table without a SECREL relocation".into()))?;
        let has_columns = flags & 1 != 0;
        let mut rows = vec![];
        let mut o = body + 12;
        while o + 12 <= end {
            let file = file_index(u32_at(b, o)?, &mut out)?;
            let n = u32_at(b, o + 4)? as usize;
            let cb = u32_at(b, o + 8)? as usize;
            for k in 0..n {
                let e = o + 12 + k * 8;
                rows.push(Row {
                    offset: u32_at(b, e)?,
                    file,
                    line: u32_at(b, e + 4)? & 0x00FF_FFFF,
                });
            }
            let _ = has_columns; // columns (if any) are covered by cb
            if cb < 12 {
                return Err(Error("bad line block size".into()));
            }
            o += cb;
        }
        // Stable sort keeps NASM's order for rows at the same offset.
        rows.sort_by_key(|r| r.offset);
        out.tables.push(LineTable {
            symbol: reloc.symbol,
            base: off_con,
            size,
            rows,
        });
    }
    Ok(Some(out))
}
