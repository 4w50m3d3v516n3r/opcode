//! Quick projects (spec section 6): a single `.c/.cpp/.asm/.s/.S` file built
//! into `<base>\<hash>-<arch>-<config>` with the toolchains' `defaultFlags`.

use std::path::{Path, PathBuf};

use opcode_toolchain::model::ToolchainDef;
use opcode_toolchain::store::ToolchainConfig;
use serde::Serialize;

use crate::runner::Step;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Lang {
    C,
    Cpp,
    Gas,
    Nasm,
}

impl Lang {
    pub fn of(file: &Path) -> Option<Self> {
        let ext = file.extension()?.to_str()?;
        Some(match ext {
            "c" => Self::C,
            "cpp" | "cc" | "cxx" | "c++" => Self::Cpp,
            "s" | "S" | "sx" => Self::Gas,
            "asm" | "nasm" => Self::Nasm,
            _ => return None,
        })
    }
    fn key(self) -> &'static str {
        match self {
            Self::C => "c",
            Self::Cpp => "cpp",
            Self::Gas => "gas",
            Self::Nasm => "nasm",
        }
    }
}

/// `defaultFlags(config)` for a language: `*` entries, then the configuration's.
pub fn default_flags(defs: &[ToolchainDef], lang: &str, config: &str) -> Vec<String> {
    let mut out = Vec::new();
    for key in ["*", config] {
        for d in defs {
            if let Some(f) = d.default_flags.get(lang).and_then(|m| m.get(key)) {
                out.extend(f.iter().cloned());
            }
        }
    }
    out
}

/// FNV-1a: stable across Rust versions (folder names must not change).
fn fnv(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ b as u64).wrapping_mul(0x100_0000_01b3)
    })
}

pub fn quick_dir(base: &Path, file: &Path, arch: &str, config: &str) -> PathBuf {
    let key = file.display().to_string().to_ascii_lowercase();
    base.join(format!(
        "{}-{:012x}-{arch}-{}",
        file.file_stem()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default(),
        fnv(&key) & 0xffff_ffff_ffff,
        config.to_ascii_lowercase()
    ))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickPlan {
    pub dir: PathBuf,
    pub lang: Lang,
    pub steps: Vec<Step>,
    pub exe: PathBuf,
    /// The compile command (for the assembly/preprocessed views).
    pub compile: Vec<String>,
}

pub fn plan(
    file: &Path,
    base: &Path,
    arch: &str,
    config: &str,
    defs: &[ToolchainDef],
    cfg: &ToolchainConfig,
    dwarf: Option<&crate::cmake::DwarfTool>,
) -> Result<QuickPlan, String> {
    let lang = Lang::of(file).ok_or_else(|| {
        format!(
            "{} is not a C, C++, NASM or GAS file",
            file.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        )
    })?;
    let tools = cfg.tool_paths();
    let tool = |id: &str| {
        tools.get(id).cloned().ok_or_else(|| {
            format!("{id} is not available in the {arch} toolchain; run Toolchain Setup")
        })
    };
    let dir = quick_dir(base, file, arch, config);
    let stem = file
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "a".into());
    let exe = dir.join(format!("{stem}.exe"));
    let src = file.display().to_string();
    let out = exe.display().to_string();
    let link = default_flags(defs, "link", config);
    let mut steps = Vec::new();
    let compile: Vec<String>;
    match lang {
        Lang::C | Lang::Cpp | Lang::Gas => {
            let driver = tool(if lang == Lang::Cpp { "g++" } else { "gcc" })?;
            let mut args = default_flags(defs, lang.key(), config);
            args.extend([src, "-o".into(), out]);
            args.extend(link);
            compile = std::iter::once(driver.display().to_string())
                .chain(args.iter().cloned())
                .collect();
            steps.push(Step {
                title: format!("Compile and link {stem}"),
                program: driver,
                args,
                cwd: dir.clone(),
            });
        }
        Lang::Nasm => {
            let nasm = tool("nasm")?;
            let gcc = tool("gcc")?;
            let obj = dir.join(format!("{stem}.obj")).display().to_string();
            let mut args = vec![
                "-f".into(),
                if arch == "x86" { "win32" } else { "win64" }.into(),
            ];
            args.extend(default_flags(defs, "nasm", config));
            // %include resolves next to the source, as users expect.
            if let Some(parent) = file.parent() {
                args.push(format!("-I{}\\", parent.display()));
            }
            let debug = matches!(config, "Debug" | "RelWithDebInfo");
            let dwarf = dwarf.filter(|_| debug);
            if dwarf.is_some() {
                args.extend(["-g".into(), "-F".into(), "cv8".into()]);
            }
            args.extend([src, "-o".into(), obj.clone()]);
            compile = vec![];
            steps.push(Step {
                title: format!("Assemble {stem}"),
                program: nasm,
                args,
                cwd: dir.clone(),
            });
            if let Some(t) = dwarf {
                // NASM source-level debug info for GDB (ADR-010).
                steps.push(Step {
                    title: format!("Debug info for {stem}"),
                    program: t.program.clone(),
                    args: t.args.iter().cloned().chain([obj.clone()]).collect(),
                    cwd: dir.clone(),
                });
            }
            let mut largs = vec![obj, "-o".into(), out];
            largs.extend(link);
            steps.push(Step {
                title: format!("Link {stem}"),
                program: gcc,
                args: largs,
                cwd: dir.clone(),
            });
        }
    }
    Ok(QuickPlan {
        dir,
        lang,
        steps,
        exe,
        compile,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use opcode_toolchain::env::{Environment, Subsystem};
    use opcode_toolchain::store::{ConfigStatus, Preferences, ToolEntry};
    use std::collections::BTreeMap;

    fn cfg(arch_sub: Subsystem) -> ToolchainConfig {
        let t = |p: &str| ToolEntry {
            path: PathBuf::from(p),
            version: None,
            fingerprint: None,
        };
        ToolchainConfig {
            version: 2,
            status: ConfigStatus::Ready,
            environment: Environment::msys2(Path::new(r"C:\msys64"), arch_sub),
            tools: BTreeMap::from([
                ("gcc".into(), t(r"C:\m\gcc.exe")),
                ("g++".into(), t(r"C:\m\g++.exe")),
                ("nasm".into(), t(r"C:\m\nasm.exe")),
            ]),
            skipped: vec![],
            preferences: Preferences::default(),
            validated_at_ms: 0,
            probes: vec![],
        }
    }

    fn defs() -> Vec<ToolchainDef> {
        vec![
            serde_json::from_value(serde_json::json!({
                "id": "gcc", "name": "gcc",
                "defaultFlags": {
                    "c": { "*": ["-Wall"], "Debug": ["-g3", "-O0"], "Release": ["-O2"] },
                    "cpp": { "*": ["-std=c++23"], "Debug": ["-g3"] }
                }
            }))
            .unwrap(),
        ]
    }

    #[test]
    fn plans_by_language() {
        let base = Path::new(r"C:\q");
        let p = plan(
            Path::new(r"C:\w\hello.c"),
            base,
            "x64",
            "Debug",
            &defs(),
            &cfg(Subsystem::Ucrt64),
            None,
        )
        .unwrap();
        assert_eq!(p.steps.len(), 1);
        assert_eq!(p.steps[0].args[..3], ["-Wall", "-g3", "-O0"]);
        assert!(p.exe.ends_with("hello.exe"));
        assert_eq!(p.compile[0], r"C:\m\gcc.exe");

        let p = plan(
            Path::new(r"C:\w\x.cpp"),
            base,
            "x64",
            "Release",
            &defs(),
            &cfg(Subsystem::Ucrt64),
            None,
        )
        .unwrap();
        assert_eq!(p.steps[0].program, PathBuf::from(r"C:\m\g++.exe"));
        assert_eq!(p.steps[0].args[0], "-std=c++23");

        let p = plan(
            Path::new(r"C:\w\boot.asm"),
            base,
            "x86",
            "Debug",
            &defs(),
            &cfg(Subsystem::Mingw32),
            None,
        )
        .unwrap();
        assert_eq!(p.steps.len(), 2);
        assert_eq!(p.steps[0].args[..2], ["-f", "win32"]);
        assert!(
            p.steps[0].args.contains(&r"-IC:\w\".to_string()),
            "%include next to the source"
        );

        // Debug + converter: CodeView, then the DWARF step, then the link.
        let tool = crate::cmake::DwarfTool {
            program: PathBuf::from(r"C:\o\opcode.exe"),
            args: vec!["--nasm-dwarf".into()],
        };
        let asm = Path::new(r"C:\w\boot.asm");
        let p = plan(
            asm,
            base,
            "x64",
            "Debug",
            &defs(),
            &cfg(Subsystem::Ucrt64),
            Some(&tool),
        )
        .unwrap();
        assert_eq!(p.steps.len(), 3);
        assert!(p.steps[0].args.windows(3).any(|w| w == ["-g", "-F", "cv8"]));
        assert_eq!(p.steps[1].program, PathBuf::from(r"C:\o\opcode.exe"));
        assert_eq!(p.steps[1].args[0], "--nasm-dwarf");
        // Release: no debug info.
        let p = plan(
            asm,
            base,
            "x64",
            "Release",
            &defs(),
            &cfg(Subsystem::Ucrt64),
            Some(&tool),
        )
        .unwrap();
        assert_eq!(p.steps.len(), 2);

        assert!(
            plan(
                Path::new(r"C:\w\notes.txt"),
                base,
                "x64",
                "Debug",
                &defs(),
                &cfg(Subsystem::Ucrt64),
                None
            )
            .is_err()
        );
    }

    #[test]
    fn quick_dirs_are_stable_and_distinct() {
        let b = Path::new(r"C:\q");
        let a = quick_dir(b, Path::new(r"C:\w\a.c"), "x64", "Debug");
        assert_eq!(a, quick_dir(b, Path::new(r"C:\W\A.C"), "x64", "Debug"));
        assert_ne!(a, quick_dir(b, Path::new(r"C:\w2\a.c"), "x64", "Debug"));
        assert_ne!(a, quick_dir(b, Path::new(r"C:\w\a.c"), "x86", "Debug"));
    }
}
