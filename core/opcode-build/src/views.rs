//! Views (spec section 6): assembly output (Intel/AT&T, source interleaved),
//! preprocessed output, and PE information. Commands derive from the file's
//! entry in `compile_commands.json`, so the view shows what the build does.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
pub struct CompileEntry {
    pub directory: PathBuf,
    pub file: PathBuf,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub arguments: Option<Vec<String>>,
    #[serde(default)]
    pub output: Option<String>,
}

impl CompileEntry {
    pub fn args(&self) -> Vec<String> {
        match (&self.arguments, &self.command) {
            (Some(a), _) => a.clone(),
            (None, Some(c)) => split_command(c),
            _ => vec![],
        }
    }

    /// Absolute source path with Windows separators (CMake writes `/`).
    pub fn abs_file(&self) -> PathBuf {
        let p = if self.file.is_absolute() {
            self.file.clone()
        } else {
            self.directory.join(&self.file)
        };
        PathBuf::from(p.display().to_string().replace('/', "\\"))
    }
}

pub fn load_compile_db(build_dir: &Path) -> Vec<CompileEntry> {
    std::fs::read_to_string(build_dir.join("compile_commands.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn same_file(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| {
        p.display()
            .to_string()
            .replace('/', "\\")
            .to_ascii_lowercase()
    };
    n(a) == n(b)
}

/// The entry compiling `file`. Paths are compared as text first; failing
/// that, by their real long form, so an 8.3 short path (`C:\Users\RUNNER~1`,
/// as TEMP often is) finds the entry CMake wrote with the long one. Only
/// entries whose file name could match are looked up on disk.
pub fn find_entry<'a>(db: &'a [CompileEntry], file: &Path) -> Option<&'a CompileEntry> {
    if let Some(e) = db.iter().find(|e| same_file(&e.abs_file(), file)) {
        return Some(e);
    }
    let real = long_path(file)?;
    let names: Vec<String> = [file, real.as_path()]
        .iter()
        .filter_map(|p| {
            p.file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
        })
        .collect();
    db.iter().find(|e| {
        let f = e.abs_file();
        let named = f
            .file_name()
            .map(|n| names.contains(&n.to_string_lossy().to_ascii_lowercase()))
            .unwrap_or(false);
        // A short file name (MAIN~1.C) can only be resolved on disk.
        let short = f
            .file_name()
            .is_some_and(|n| n.to_string_lossy().contains('~'));
        (named || short) && long_path(&f).is_some_and(|g| same_file(&g, &real))
    })
}

/// The real path of an existing file, without the `\\?\` prefix.
fn long_path(p: &Path) -> Option<std::path::PathBuf> {
    let c = std::fs::canonicalize(p).ok()?;
    let s = c.to_string_lossy();
    Some(match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => std::path::PathBuf::from(rest),
        _ => c.clone(),
    })
}

impl CompileEntry {
    /// The object file as Ninja names it: relative to the build folder, with
    /// `/` (CMake 4 writes `output` as an absolute path).
    pub fn ninja_output(&self) -> Option<String> {
        let out = self.output.clone().or_else(|| {
            let a = self.args();
            a.iter()
                .position(|x| x == "-o")
                .and_then(|i| a.get(i + 1).cloned())
        })?;
        let out = out.replace('\\', "/");
        let dir = self.directory.display().to_string().replace('\\', "/");
        let dir = dir.trim_end_matches('/');
        let rel = match out.get(..dir.len()) {
            Some(head) if head.eq_ignore_ascii_case(dir) && out[dir.len()..].starts_with('/') => {
                out[dir.len() + 1..].to_string()
            }
            _ => out,
        };
        Some(rel)
    }
}

/// Object output (ninja target name) → source file, for build timings.
pub fn sources_by_output(db: &[CompileEntry]) -> HashMap<String, PathBuf> {
    db.iter()
        .filter_map(|e| Some((crate::log::norm(&e.ninja_output()?), e.abs_file())))
        .collect()
}

/// Splits a compile command the way CMake writes them for MinGW: whitespace
/// separated, double quotes group, `\"` is a literal quote, other
/// backslashes are path separators.
pub fn split_command(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut has = false;
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
                has = true;
            }
            '"' => {
                in_quotes = !in_quotes;
                has = true;
            }
            c if c.is_whitespace() && !in_quotes => {
                if has {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            c => {
                cur.push(c);
                has = true;
            }
        }
    }
    if has {
        out.push(cur);
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ViewKind {
    /// `-S -fverbose-asm -masm=intel`
    AsmIntel,
    /// `-S -fverbose-asm -masm=att`
    AsmAtt,
    /// `-E`
    Preprocessed,
}

/// Turn a compile command into one that writes the view to stdout: drops
/// `-c`, `-o <file>` and dependency-file flags; keeps defines, includes,
/// optimisation and `-g` (which makes GCC interleave source lines).
pub fn view_args(compile: &[String], kind: ViewKind) -> Result<Vec<String>, String> {
    if compile.is_empty() {
        return Err("empty compile command".into());
    }
    let mut out = vec![compile[0].clone()];
    let mut skip = 0;
    for a in &compile[1..] {
        if skip > 0 {
            skip -= 1;
            continue;
        }
        match a.as_str() {
            "-c" | "-MD" | "-MMD" | "-MP" => {}
            "-o" | "-MF" | "-MT" | "-MQ" => skip = 1,
            s if s.starts_with("-masm=") || s.starts_with("-fdiagnostics-color") => {}
            s if s.starts_with("-o") && s.len() > 2 => {}
            _ => out.push(a.clone()),
        }
    }
    match kind {
        ViewKind::AsmIntel | ViewKind::AsmAtt => {
            if !out.iter().any(|a| a.starts_with("-g")) {
                out.push("-g".into());
            }
            out.extend([
                "-S".into(),
                "-fverbose-asm".into(),
                if kind == ViewKind::AsmIntel {
                    "-masm=intel"
                } else {
                    "-masm=att"
                }
                .into(),
            ]);
        }
        ViewKind::Preprocessed => out.push("-E".into()),
    }
    out.extend(["-o".into(), "-".into(), "-fdiagnostics-color=never".into()]);
    Ok(out)
}

/// A line of assembly output and the source line it came from
/// (`# main.c:12:   x = y;` comments), for linked highlighting.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsmMap {
    /// 1-based asm line → 1-based source line (only for lines after a marker).
    pub lines: Vec<(u32, u32)>,
}

pub fn map_source_lines(asm: &str, source_name: &str) -> AsmMap {
    let marker = Regex::new(r"^\s*[#;] (.+?):(\d+):").unwrap();
    let mut current: Option<u32> = None;
    let mut lines = Vec::new();
    let name = source_name.to_ascii_lowercase();
    for (i, l) in asm.lines().enumerate() {
        if let Some(c) = marker.captures(l) {
            let f = c[1].replace('\\', "/").to_ascii_lowercase();
            current = (f.rsplit('/').next() == Some(name.as_str()))
                .then(|| c[2].parse().ok())
                .flatten();
        } else if !l.starts_with(char::is_whitespace)
            && !l.starts_with('.')
            && l.trim_end().ends_with(':')
        {
            // A function label: source mapping restarts.
            current = None;
        }
        if let Some(s) = current {
            lines.push((i as u32 + 1, s));
        }
    }
    AsmMap { lines }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeInfo {
    pub file: PathBuf,
    /// Selected header fields (`Subsystem`, `ImageBase`, `AddressOfEntryPoint`, ...).
    pub headers: Vec<(String, String)>,
    pub sections: Vec<Section>,
    pub imports: Vec<Import>,
    pub exports: Vec<String>,
    pub symbols: Vec<Symbol>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub name: String,
    pub size: u64,
    pub vma: String,
    pub file_offset: u64,
    pub flags: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Import {
    pub dll: String,
    pub functions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbol {
    pub address: String,
    pub kind: String,
    pub name: String,
}

const HEADER_KEYS: &[&str] = &[
    "Magic",
    "MajorLinkerVersion",
    "AddressOfEntryPoint",
    "ImageBase",
    "SectionAlignment",
    "FileAlignment",
    "MajorSubsystemVersion",
    "SizeOfImage",
    "Subsystem",
    "DllCharacteristics",
    "SizeOfStackReserve",
    "SizeOfHeapReserve",
];

/// `objdump -h` section table.
pub fn parse_sections(text: &str) -> Vec<Section> {
    let re = Regex::new(
        r"^\s*\d+\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+[0-9a-fA-F]+\s+([0-9a-fA-F]+)\s+\S+",
    )
    .unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        if let Some(c) = re.captures(l) {
            out.push(Section {
                name: c[1].to_string(),
                size: u64::from_str_radix(&c[2], 16).unwrap_or(0),
                vma: c[3].to_string(),
                file_offset: u64::from_str_radix(&c[4], 16).unwrap_or(0),
                flags: lines
                    .get(i + 1)
                    .map(|f| f.trim().to_string())
                    .unwrap_or_default(),
            });
        }
    }
    out
}

/// `objdump -p`: header fields, import tables, export names.
pub fn parse_private_headers(text: &str, info: &mut PeInfo) {
    let mut in_imports = false;
    let mut in_exports = false;
    let import_fn = Regex::new(r"^\s+[0-9a-fA-F]+\s+\d+\s+(\S+)").unwrap();
    let export =
        Regex::new(r"^\s*\[\s*\d+\]\s+(?:\+base\[\s*\d+\]\s+[0-9a-fA-F]+\s+)?(\S+)\s*$").unwrap();
    for l in text.lines() {
        let t = l.trim();
        if let Some((k, v)) = t.split_once(char::is_whitespace)
            && HEADER_KEYS.contains(&k)
            && !in_imports
            && !in_exports
        {
            info.headers.push((k.to_string(), v.trim().to_string()));
            continue;
        }
        if t.starts_with("The Import Tables") {
            in_imports = true;
            in_exports = false;
            continue;
        }
        if t.starts_with("[Ordinal/Name Pointer] Table") {
            in_exports = true;
            in_imports = false;
            continue;
        }
        if t.starts_with("The Function Table")
            || t.starts_with("PE File Base Relocations")
            || t.starts_with("The .rsrc")
        {
            in_imports = false;
            in_exports = false;
        }
        if in_imports {
            if let Some(dll) = t.strip_prefix("DLL Name:") {
                info.imports.push(Import {
                    dll: dll.trim().to_string(),
                    functions: vec![],
                });
            } else if let Some(c) = import_fn.captures(l)
                && let Some(last) = info.imports.last_mut()
                && !t.starts_with("vma:")
            {
                last.functions.push(c[1].to_string());
            }
        } else if in_exports {
            if let Some(c) = export.captures(l) {
                info.exports.push(c[1].to_string());
            } else if t.is_empty() && !info.exports.is_empty() {
                in_exports = false;
            }
        }
    }
}

/// `nm -C --defined-only -n`: `address kind name`.
pub fn parse_symbols(text: &str, limit: usize) -> Vec<Symbol> {
    text.lines()
        .filter_map(|l| {
            let mut it = l.splitn(3, ' ');
            let (a, k, n) = (it.next()?, it.next()?, it.next()?);
            (a.len() >= 8 && a.chars().all(|c| c.is_ascii_hexdigit())).then(|| Symbol {
                address: a.to_string(),
                kind: k.to_string(),
                name: n.to_string(),
            })
        })
        .take(limit)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The 8.3 short form of an existing path, if the volume makes them.
    fn short_path(p: &Path) -> Option<std::path::PathBuf> {
        use std::os::windows::process::CommandExt;
        // raw_arg: cmd does not understand Rust's \" quoting.
        let out = std::process::Command::new("cmd")
            .raw_arg(r#"/d /c for %I in ("%OPCODE_SHORT%") do @echo %~sI"#)
            .env("OPCODE_SHORT", p)
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!s.is_empty() && s.contains('~')).then(|| std::path::PathBuf::from(s))
    }

    #[test]
    fn finds_an_entry_through_an_8_3_short_path() {
        let dir =
            std::env::temp_dir().join(format!("opcode long folder name {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("main.c");
        std::fs::write(&file, "int main(void) { return 0; }\n").unwrap();
        let long = long_path(&file).unwrap();
        let db: Vec<CompileEntry> = serde_json::from_value(serde_json::json!([
            { "directory": dir, "file": long, "command": "gcc -c main.c" }
        ]))
        .unwrap();
        assert!(find_entry(&db, &long).is_some());
        assert!(find_entry(&db, &dir.join("other.c")).is_none());
        // Volumes with 8.3 names turned off have no short form to test.
        let short = short_path(&file);
        eprintln!("short form: {short:?}");
        if let Some(short) = short {
            assert_ne!(short, long);
            assert!(
                find_entry(&db, &short).is_some(),
                "{} not found",
                short.display()
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn splits_cmake_mingw_commands() {
        let c = r#"C:\msys64\ucrt64\bin\gcc.exe -DNAME=\"x y\" -IC:/p/include "-IC:/Program Files/x" -g -o CMakeFiles\app.dir\main.c.obj -c C:\p\main.c"#;
        assert_eq!(
            split_command(c),
            [
                r"C:\msys64\ucrt64\bin\gcc.exe",
                r#"-DNAME="x"#,
                r#"y""#,
                "-IC:/p/include",
                "-IC:/Program Files/x",
                "-g",
                "-o",
                r"CMakeFiles\app.dir\main.c.obj",
                "-c",
                r"C:\p\main.c"
            ]
        );
    }

    #[test]
    fn ninja_outputs_are_relative_to_the_build_folder() {
        let e: CompileEntry = serde_json::from_value(serde_json::json!({
            "directory": "F:/p/build/x64-debug",
            "file": "F:/p/src/main.c",
            "command": "gcc -o CMakeFiles\\app.dir\\src\\main.c.obj -c F:\\p\\src\\main.c",
            "output": "F:/p/build/x64-debug/CMakeFiles/app.dir/src/main.c.obj"
        }))
        .unwrap();
        assert_eq!(
            e.ninja_output().as_deref(),
            Some("CMakeFiles/app.dir/src/main.c.obj")
        );
        let old = CompileEntry { output: None, ..e };
        assert_eq!(
            old.ninja_output().as_deref(),
            Some("CMakeFiles/app.dir/src/main.c.obj")
        );
        let map = sources_by_output(&[old]);
        assert_eq!(
            map.get("cmakefiles/app.dir/src/main.c.obj"),
            Some(&PathBuf::from(r"F:\p\src\main.c"))
        );
    }

    #[test]
    fn view_commands_write_to_stdout() {
        let compile: Vec<String> = [
            "gcc", "-DX", "-O2", "-MD", "-MT", "a.o", "-MF", "a.d", "-o", "a.o", "-c", "main.c",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(
            view_args(&compile, ViewKind::AsmIntel).unwrap(),
            [
                "gcc",
                "-DX",
                "-O2",
                "main.c",
                "-g",
                "-S",
                "-fverbose-asm",
                "-masm=intel",
                "-o",
                "-",
                "-fdiagnostics-color=never"
            ]
        );
        assert_eq!(
            view_args(&compile, ViewKind::Preprocessed).unwrap(),
            [
                "gcc",
                "-DX",
                "-O2",
                "main.c",
                "-E",
                "-o",
                "-",
                "-fdiagnostics-color=never"
            ]
        );
    }

    #[test]
    fn maps_asm_lines_to_source_lines() {
        let asm = "\"sq\":\n\tpush\trbp\n # a.c:2:     int y = x * x;\n\tmov\teax, 1\n\timul\teax, eax\n # a.c:3:     return y + 1;\n\tadd\teax, 1\n # other.h:9: x\n\tnop\n";
        let m = map_source_lines(asm, "a.c");
        assert_eq!(m.lines, vec![(3, 2), (4, 2), (5, 2), (6, 3), (7, 3)]);
        // CMake passes absolute paths: "# C:/p/src/a.c:2: ..."
        let abs = asm.replace("# a.c:", "# C:/p/src/a.c:");
        assert_eq!(map_source_lines(&abs, "a.c").lines, m.lines);
    }

    #[test]
    fn parses_objdump_and_nm() {
        let h = "Sections:\nIdx Name          Size      VMA               LMA               File off  Algn\n  0 .text         00001a28  0000000140001000  0000000140001000  00000600  2**4\n                  CONTENTS, ALLOC, LOAD, READONLY, CODE\n  1 .data         00000100  0000000140003000  0000000140003000  00002200  2**4\n                  CONTENTS, ALLOC, LOAD, DATA\n";
        let s = parse_sections(h);
        assert_eq!(s.len(), 2);
        assert_eq!(
            (s[0].name.as_str(), s[0].size, s[0].file_offset),
            (".text", 0x1a28, 0x600)
        );
        assert!(s[0].flags.contains("CODE"));

        let p = "Magic\t\t\t020b\t(PE32+)\nSubsystem\t\t00000003\t(Windows CUI)\n\nThe Import Tables (interpreted .idata section contents)\n vma:            Hint    Time      Forward  DLL       First\n\n\tDLL Name: KERNEL32.dll\n\tvma:     Hint/Ord Member-Name Bound-To\n\ta3f8\t  284  DeleteCriticalSection\n\ta410\t  320  EnterCriticalSection\n\n\tDLL Name: api-ms-win-crt-stdio-l1-1-0.dll\n\tvma:     Hint/Ord Member-Name Bound-To\n\ta500\t    0  __acrt_iob_func\n\n[Ordinal/Name Pointer] Table -- Ordinal Base 1\n\t[   0] +base[   1] 0000 add\n\t[   1] +base[   2] 0001 sub\n\nThe Function Table (interpreted .pdata section contents)\n";
        let mut info = PeInfo::default();
        parse_private_headers(p, &mut info);
        assert!(
            info.headers
                .iter()
                .any(|(k, v)| k == "Subsystem" && v.contains("Windows CUI"))
        );
        assert_eq!(info.imports.len(), 2);
        assert_eq!(
            info.imports[0].functions,
            ["DeleteCriticalSection", "EnterCriticalSection"]
        );
        assert_eq!(info.exports, ["add", "sub"]);

        let n = "0000000140001450 T main\n0000000140003000 D counter\n                 U puts\n";
        let syms = parse_symbols(n, 10);
        assert_eq!(syms.len(), 2);
        assert_eq!(syms[0].name, "main");
    }
}
