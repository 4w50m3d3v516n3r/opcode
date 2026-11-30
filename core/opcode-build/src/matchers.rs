//! Problem matchers (ADR-011 §5): build output lines → diagnostics.

use std::path::{Path, PathBuf};

use opcode_toolchain::model::{ProblemMatcherDef, ToolchainDef};
use regex::Regex;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub file: PathBuf,
    /// 1-based; 0 = whole file (linker messages without a line).
    pub line: u32,
    pub column: u32,
    pub severity: Severity,
    pub message: String,
    pub source: String,
}

struct Matcher {
    re: Regex,
    def: ProblemMatcherDef,
}

pub struct Matchers(Vec<Matcher>);

fn severity(word: &str) -> Option<Severity> {
    let w = word.to_ascii_lowercase();
    if w.contains("error") || w.contains("fatal") || w.contains("panic") {
        Some(Severity::Error)
    } else if w.contains("warning") {
        Some(Severity::Warning)
    } else if w.contains("note") || w.contains("info") {
        Some(Severity::Info)
    } else {
        None
    }
}

impl Matchers {
    /// Compiles every matcher; invalid regexes are reported, not fatal.
    pub fn from_defs(defs: &[ToolchainDef]) -> (Self, Vec<String>) {
        let mut list = Vec::new();
        let mut errors = Vec::new();
        for d in defs.iter().flat_map(|t| &t.problem_matchers) {
            match Regex::new(&d.regex) {
                Ok(re) => list.push(Matcher { re, def: d.clone() }),
                Err(e) => errors.push(format!("problem matcher {}: {e}", d.id)),
            }
        }
        (Self(list), errors)
    }

    /// The first matcher that matches wins. Relative paths resolve against `cwd`.
    pub fn match_line(&self, line: &str, cwd: &Path) -> Option<Diagnostic> {
        let line = line.trim_end_matches(['\r', '\n']);
        for m in &self.0 {
            let Some(c) = m.re.captures(line) else {
                continue;
            };
            let group = |i: Option<usize>| i.and_then(|i| c.get(i)).map(|g| g.as_str());
            let Some(file) = group(Some(m.def.file)).filter(|f| !f.is_empty()) else {
                continue;
            };
            let num = |i: Option<usize>| group(i).and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
            let sev = group(m.def.severity)
                .and_then(severity)
                .or_else(|| severity(&m.def.default_severity))
                .unwrap_or(Severity::Error);
            return Some(Diagnostic {
                file: resolve(file, cwd),
                line: num(m.def.line),
                column: num(m.def.column),
                severity: sev,
                message: group(Some(m.def.message))
                    .unwrap_or_default()
                    .trim()
                    .to_string(),
                source: m.def.source.clone(),
            });
        }
        None
    }
}

/// Absolute, backslash-separated, `.`/`..` removed (no filesystem access).
pub fn resolve(file: &str, cwd: &Path) -> PathBuf {
    let p = PathBuf::from(file.replace('/', "\\"));
    let p = if p.is_absolute() { p } else { cwd.join(p) };
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn defs() -> Vec<ToolchainDef> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        ["toolchain-gcc", "toolchain-nasm", "toolchain-cmake"]
            .iter()
            .flat_map(|p| {
                let text = std::fs::read_to_string(root.join(p).join("plugin.json")).unwrap();
                let v: serde_json::Value = serde_json::from_str(&text).unwrap();
                serde_json::from_value::<Vec<ToolchainDef>>(v["contributes"]["toolchains"].clone())
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn bundled_matchers_understand_real_messages() {
        let (m, errors) = Matchers::from_defs(&defs());
        assert!(errors.is_empty(), "{errors:?}");
        let cwd = Path::new(r"C:\p\build\x64-debug");
        let cases: &[(&str, &str, u32, u32, Severity, &str)] = &[
            (
                "C:/p/src/main.c:7:5: error: implicit declaration of function 'foo' [-Wimplicit-function-declaration]",
                r"C:\p\src\main.c",
                7,
                5,
                Severity::Error,
                "gcc",
            ),
            (
                "../../src/util.cpp:12:10: warning: unused variable 'x' [-Wunused-variable]",
                r"C:\p\src\util.cpp",
                12,
                10,
                Severity::Warning,
                "gcc",
            ),
            (
                "C:\\p\\src\\main.c:3:1: note: declared here",
                r"C:\p\src\main.c",
                3,
                1,
                Severity::Info,
                "gcc",
            ),
            (
                "C:/p/src/hello.s:9: Error: no such instruction: `movz eax,1'",
                r"C:\p\src\hello.s",
                9,
                0,
                Severity::Error,
                "as",
            ),
            (
                "C:/p/src/hello.asm:5: error: parser: instruction expected",
                r"C:\p\src\hello.asm",
                5,
                0,
                Severity::Error,
                "nasm",
            ),
            (
                "hello.asm:8: warning: label alone on a line without a colon might be in error [-w+label-orphan]",
                r"C:\p\build\x64-debug\hello.asm",
                8,
                0,
                Severity::Warning,
                "nasm",
            ),
            (
                "C:/msys64/ucrt64/bin/../lib/gcc/x86_64-w64-mingw32/16.1.0/../../../../x86_64-w64-mingw32/bin/ld.exe: C:/p/src/main.c:9:(.text+0x15): undefined reference to `missing'",
                r"C:\p\src\main.c",
                9,
                0,
                Severity::Error,
                "ld",
            ),
            (
                "C:/msys64/ucrt64/bin/ld.exe: CMakeFiles/app.dir/main.c.obj:main.c:(.text+0x15): undefined reference to `missing'",
                r"C:\p\build\x64-debug\CMakeFiles\app.dir\main.c.obj",
                0,
                0,
                Severity::Error,
                "ld",
            ),
            (
                "CMake Error at CMakeLists.txt:4 (add_executable):",
                r"C:\p\build\x64-debug\CMakeLists.txt",
                4,
                0,
                Severity::Error,
                "cmake",
            ),
        ];
        for (line, file, l, c, sev, src) in cases {
            let d = m
                .match_line(line, cwd)
                .unwrap_or_else(|| panic!("no match: {line}"));
            assert_eq!(
                (
                    d.file.to_str().unwrap(),
                    d.line,
                    d.column,
                    d.severity,
                    d.source.as_str()
                ),
                (*file, *l, *c, *sev, *src),
                "{line}"
            );
        }
        for noise in [
            "[3/10] Building C object CMakeFiles/app.dir/main.c.obj",
            "C:/p/src/main.c: In function 'main':",
            "    7 |     foo();",
            "collect2.exe: error: ld returned 1 exit status",
            "ninja: build stopped: subcommand failed.",
        ] {
            assert_eq!(m.match_line(noise, cwd), None, "{noise}");
        }
    }
}
