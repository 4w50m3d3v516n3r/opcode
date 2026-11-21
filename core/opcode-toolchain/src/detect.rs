//! Detection: candidate environments and the tools found in each.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::env::{Environment, Subsystem};
use crate::model::{ToolDef, ToolchainDef};
use crate::proc;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hints {
    /// MSYS2 roots from settings / the wizard ("I have it, point to it").
    #[serde(default)]
    pub msys2_roots: Vec<PathBuf>,
    /// Look in the usual places (C:\msys64, registry, PATH). Off for isolated tests.
    #[serde(default = "yes")]
    pub search_defaults: bool,
    /// Include 32-bit (MINGW32) environments.
    #[serde(default)]
    pub include_x86: bool,
    /// Tool id → executable chosen by the user.
    #[serde(default)]
    pub overrides: BTreeMap<String, PathBuf>,
    /// Standalone MinGW-w64/WinLibs folders chosen by the user (the folder or its `bin`).
    #[serde(default)]
    pub standalone: Vec<PathBuf>,
}

/// Classify a folder the user picked: an MSYS2 root, a MinGW-w64 bin folder, or neither.
pub fn classify_folder(p: &Path) -> Option<(bool, PathBuf)> {
    if is_msys2_root(p) {
        return Some((true, p.to_path_buf()));
    }
    // ...\msys64\ucrt64 or ...\msys64\usr picked instead of the root: walk up.
    let leaf = p
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ["ucrt64", "mingw64", "mingw32", "clang64", "usr"].contains(&leaf.as_str())
        && let Some(parent) = p.parent()
        && is_msys2_root(parent)
    {
        return Some((true, parent.to_path_buf()));
    }
    for bin in [
        p.to_path_buf(),
        p.join("bin"),
        p.join("mingw64").join("bin"),
    ] {
        if bin.join("gcc.exe").is_file() {
            return Some((false, bin));
        }
    }
    None
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ToolStatus {
    Found,
    Missing,
    TooOld { min: String },
    Broken { reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolReport {
    pub id: String,
    pub name: String,
    pub toolchain: String,
    pub required: bool,
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    #[serde(flatten)]
    pub status: ToolStatus,
    /// `environment`, `override`, or `extra` (found outside the environment).
    pub source: Option<String>,
    /// MSYS2 package that provides it here, if any.
    pub package: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    pub environment: Environment,
    pub tools: Vec<ToolReport>,
    pub missing_required: usize,
    pub can_install: bool,
}

fn is_msys2_root(p: &Path) -> bool {
    p.join("usr").join("bin").join("msys-2.0.dll").is_file()
}

fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .eq_ignore_ascii_case(b.to_string_lossy().trim_end_matches(['\\', '/']))
}

fn push_unique(list: &mut Vec<PathBuf>, p: PathBuf) {
    if !list.iter().any(|x| same_path(x, &p)) {
        list.push(p);
    }
}

#[cfg(windows)]
fn registry_msys2_roots() -> Vec<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let mut out = Vec::new();
    for (hive, path) in [
        (
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
    ] {
        let Ok(key) = RegKey::predef(hive).open_subkey(path) else {
            continue;
        };
        for name in key.enum_keys().flatten() {
            let Ok(sub) = key.open_subkey(&name) else {
                continue;
            };
            let display: String = sub.get_value("DisplayName").unwrap_or_default();
            if !display.starts_with("MSYS2") {
                continue;
            }
            let loc: String = sub.get_value("InstallLocation").unwrap_or_default();
            if !loc.is_empty() {
                out.push(PathBuf::from(loc));
            }
        }
    }
    out
}

#[cfg(not(windows))]
fn registry_msys2_roots() -> Vec<PathBuf> {
    Vec::new()
}

fn path_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|v| std::env::split_paths(&v).collect())
        .unwrap_or_default()
}

/// MSYS2 roots: hints first, then C:\msys64, the registry, and PATH.
pub fn msys2_roots(hints: &Hints) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for r in &hints.msys2_roots {
        push_unique(&mut roots, r.clone());
    }
    if hints.search_defaults {
        push_unique(&mut roots, PathBuf::from(r"C:\msys64"));
        for r in registry_msys2_roots() {
            push_unique(&mut roots, r);
        }
        for d in path_dirs() {
            // ...\msys64\usr\bin or ...\msys64\ucrt64\bin
            if let Some(root) = d.parent().and_then(Path::parent) {
                push_unique(&mut roots, root.to_path_buf());
            }
        }
    }
    roots.retain(|r| is_msys2_root(r));
    roots
}

/// Standalone MinGW-w64 bin folders (gcc.exe present, not inside MSYS2).
pub fn standalone_bins(hints: &Hints, msys_roots: &[PathBuf]) -> Vec<PathBuf> {
    if !hints.search_defaults {
        return Vec::new();
    }
    let mut dirs = Vec::new();
    for d in path_dirs() {
        push_unique(&mut dirs, d);
    }
    for c in [
        r"C:\mingw64\bin",
        r"C:\mingw32\bin",
        r"C:\winlibs\mingw64\bin",
        r"C:\winlibs\mingw32\bin",
    ] {
        push_unique(&mut dirs, PathBuf::from(c));
    }
    dirs.into_iter()
        .filter(|d| d.join("gcc.exe").is_file())
        .filter(|d| !msys_roots.iter().any(|r| d.starts_with(r)))
        .collect()
}

pub fn environments(hints: &Hints) -> Vec<Environment> {
    let mut hints = hints.clone();
    let mut picked_bins = Vec::new();
    for p in &hints.standalone.clone() {
        match classify_folder(p) {
            Some((true, root)) => hints.msys2_roots.push(root),
            Some((false, bin)) => picked_bins.push(bin),
            None => {}
        }
    }
    let hints = &hints;
    let roots = msys2_roots(hints);
    let mut envs = Vec::new();
    for b in picked_bins {
        if !envs
            .iter()
            .any(|e: &Environment| e.bin_dirs().iter().any(|d| same_path(d, &b)))
        {
            envs.push(Environment::standalone(&b));
        }
    }
    for r in &roots {
        envs.push(Environment::msys2(r, Subsystem::Ucrt64));
        if hints.include_x86 {
            envs.push(Environment::msys2(r, Subsystem::Mingw32));
        }
    }
    for b in standalone_bins(hints, &roots) {
        if !envs
            .iter()
            .any(|e| e.bin_dirs().iter().any(|d| same_path(d, &b)))
        {
            envs.push(Environment::standalone(&b));
        }
    }
    envs
}

fn expand_location(s: &str) -> PathBuf {
    let get = |k: &str| std::env::var(k).unwrap_or_default();
    PathBuf::from(
        s.replace("${programFiles}", &get("ProgramFiles"))
            .replace("${programFilesX86}", &get("ProgramFiles(x86)"))
            .replace("${localAppData}", &get("LOCALAPPDATA"))
            .replace("${userHome}", &get("USERPROFILE")),
    )
}

/// Parse "a.b.c" into comparable numbers.
pub fn version_tuple(v: &str) -> Vec<u64> {
    v.split(['.', '-']).map_while(|p| p.parse().ok()).collect()
}

pub fn version_at_least(v: &str, min: &str) -> bool {
    let (a, b) = (version_tuple(v), version_tuple(min));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x > y;
        }
    }
    true
}

pub fn parse_version(output: &str, pattern: &str) -> Option<String> {
    regex::Regex::new(pattern)
        .ok()?
        .captures(output)?
        .get(1)
        .map(|m| m.as_str().to_string())
}

async fn inspect_tool(
    env: &Environment,
    toolchain: &str,
    def: &ToolDef,
    hints: &Hints,
) -> ToolReport {
    let exe = format!("{}.exe", def.exe);
    let mut source = None;
    let mut path = None;
    if let Some(p) = hints.overrides.get(&def.id) {
        let p = if p.is_dir() { p.join(&exe) } else { p.clone() };
        path = Some(p);
        source = Some("override".to_string());
    } else if let Some(p) = env
        .bin_dirs()
        .into_iter()
        .map(|d| d.join(&exe))
        .find(|p| p.is_file())
    {
        path = Some(p);
        source = Some("environment".to_string());
    } else if let Some(p) = def
        .extra_locations
        .iter()
        .map(|l| expand_location(l).join(&exe))
        .find(|p| p.is_file())
    {
        path = Some(p);
        source = Some("extra".to_string());
    }
    let package = def.msys2_package.as_deref().and_then(|p| env.package(p));
    let mut report = ToolReport {
        id: def.id.clone(),
        name: def.name.clone(),
        toolchain: toolchain.to_string(),
        required: def.required,
        path: path.clone(),
        version: None,
        status: ToolStatus::Missing,
        source,
        package,
    };
    let Some(path) = path else { return report };
    if !path.is_file() {
        report.status = ToolStatus::Broken {
            reason: format!("{} does not exist", path.display()),
        };
        return report;
    }
    let out = proc::run(
        &path.to_string_lossy(),
        &def.version_args,
        None,
        &env.variables(&[path.parent().map(Path::to_path_buf).unwrap_or_default()]),
        Duration::from_secs(15),
    )
    .await;
    if let Some(e) = &out.spawn_error {
        report.status = ToolStatus::Broken {
            reason: format!("cannot start: {e}"),
        };
        return report;
    }
    if out.timed_out {
        report.status = ToolStatus::Broken {
            reason: format!("`{}` did not finish within 15 s", out.command),
        };
        return report;
    }
    report.version = parse_version(&out.combined(), &def.version_regex);
    report.status = match (&report.version, &def.min_version) {
        (None, _) => ToolStatus::Broken {
            reason: format!(
                "`{}` exited with {:?} and printed no version",
                out.command, out.code
            ),
        },
        (Some(v), Some(min)) if !version_at_least(v, min) => {
            ToolStatus::TooOld { min: min.clone() }
        }
        _ => ToolStatus::Found,
    };
    report
}

pub async fn inspect(env: &Environment, defs: &[ToolchainDef], hints: &Hints) -> EnvReport {
    let mut tools = Vec::new();
    for tc in defs {
        for t in &tc.tools {
            tools.push(inspect_tool(env, &tc.id, t, hints).await);
        }
    }
    let missing_required = tools
        .iter()
        .filter(|t| t.required && t.status != ToolStatus::Found)
        .count();
    EnvReport {
        can_install: env.pacman().is_some(),
        environment: env.clone(),
        tools,
        missing_required,
    }
}

/// Inspect every candidate environment; best (fewest missing tools, MSYS2
/// UCRT64 first) comes first.
pub async fn detect(defs: &[ToolchainDef], hints: &Hints) -> Vec<EnvReport> {
    let mut reports = Vec::new();
    for env in environments(hints) {
        reports.push(inspect(&env, defs, hints).await);
    }
    reports.sort_by_key(|r| {
        (
            r.missing_required,
            r.environment.msys2_root().is_none(),
            r.environment.subsystem() != Some(Subsystem::Ucrt64),
        )
    });
    reports
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert!(version_at_least("17.2", "14"));
        assert!(version_at_least("14.0", "14"));
        assert!(!version_at_least("13.2.1", "14"));
        assert!(version_at_least("16.1.0", "16.1"));
        assert!(!version_at_least("3.4", "3.10"));
    }

    #[test]
    fn parses_tool_versions() {
        let r = r"(\d+\.\d+(?:\.\d+)?)";
        assert_eq!(
            parse_version("gcc.exe (Rev5, Built by MSYS2 project) 16.1.0", r).as_deref(),
            Some("16.1.0")
        );
        assert_eq!(
            parse_version("GNU gdb (GDB) 17.2", r).as_deref(),
            Some("17.2")
        );
        assert_eq!(
            parse_version("NASM version 3.01 compiled on Dec  3 2025", r).as_deref(),
            Some("3.01")
        );
        assert_eq!(parse_version("no digits", r), None);
    }

    fn fake_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("opcode-tc-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(r"usr\bin")).unwrap();
        std::fs::create_dir_all(root.join(r"ucrt64\bin")).unwrap();
        std::fs::write(root.join(r"usr\bin\msys-2.0.dll"), "").unwrap();
        root
    }

    #[test]
    fn finds_msys2_roots_from_hints_and_ignores_non_roots() {
        let root = fake_root("roots");
        let hints = Hints {
            msys2_roots: vec![root.clone(), std::env::temp_dir()],
            search_defaults: false,
            ..Default::default()
        };
        assert_eq!(msys2_roots(&hints), vec![root.clone()]);
        let envs = environments(&Hints {
            include_x86: true,
            ..hints
        });
        assert_eq!(envs.len(), 2);
        assert!(envs[0].id.ends_with(":ucrt64"));
    }

    #[test]
    fn classifies_picked_folders() {
        let root = fake_root("classify");
        assert_eq!(classify_folder(&root), Some((true, root.clone())));
        assert_eq!(
            classify_folder(&root.join("ucrt64")),
            Some((true, root.clone())),
            "walks up from a subsystem folder"
        );
        let mingw = root.join("winlibs");
        std::fs::create_dir_all(mingw.join("mingw64").join("bin")).unwrap();
        std::fs::write(mingw.join(r"mingw64\bin\gcc.exe"), "").unwrap();
        assert_eq!(
            classify_folder(&mingw),
            Some((false, mingw.join(r"mingw64\bin")))
        );
        assert_eq!(
            classify_folder(&std::env::temp_dir().join("nothing-here-xyz")),
            None
        );
        let envs = environments(&Hints {
            standalone: vec![mingw.clone()],
            search_defaults: false,
            ..Default::default()
        });
        assert_eq!(envs.len(), 1);
        assert!(envs[0].id.starts_with("standalone:"));
    }

    #[tokio::test]
    async fn reports_missing_and_broken_tools() {
        let root = fake_root("tools");
        // A "gcc.exe" that is not a program at all.
        std::fs::write(root.join(r"ucrt64\bin\gcc.exe"), "not an exe").unwrap();
        let defs: Vec<ToolchainDef> = serde_json::from_value(serde_json::json!([{
            "id": "gcc", "name": "GCC",
            "tools": [
                { "id": "gcc", "name": "gcc", "exe": "gcc", "msys2Package": "{prefix}-gcc" },
                { "id": "nasm", "name": "NASM", "exe": "nasm", "msys2Package": "{prefix}-nasm" },
                { "id": "opt", "name": "optional", "exe": "nope", "required": false }
            ]
        }]))
        .unwrap();
        let env = Environment::msys2(&root, Subsystem::Ucrt64);
        let r = inspect(&env, &defs, &Hints::default()).await;
        assert!(
            matches!(r.tools[0].status, ToolStatus::Broken { .. }),
            "{:?}",
            r.tools[0]
        );
        assert_eq!(r.tools[1].status, ToolStatus::Missing);
        assert_eq!(
            r.tools[1].package.as_deref(),
            Some("mingw-w64-ucrt-x86_64-nasm")
        );
        assert_eq!(r.missing_required, 2, "optional tools do not count");
        assert!(!r.can_install, "no pacman in the fake root");
    }
}
