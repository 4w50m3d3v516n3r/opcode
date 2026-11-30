//! Project model (spec section 6, ADR-011): CMake folder, Makefile folder or
//! none (quick projects build single files), plus `opcode.project.json`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const PROJECT_FILE: &str = "opcode.project.json";
pub const CONFIGURATIONS: [&str; 4] = ["Debug", "Release", "RelWithDebInfo", "MinSizeRel"];
pub const ARCHITECTURES: [&str; 2] = ["x64", "x86"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectKind {
    Cmake,
    Makefile,
    /// No build system: single files build as quick projects.
    None,
}

/// IDE-only metadata (`opcode.project.json`). Every field is optional so a
/// hand-written or missing file works.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    /// Default syntax for new GAS files: `intel` or `att`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gas_syntax: Option<String>,
    /// Architectures this project supports (default: both).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub architectures: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub run: Vec<RunProfile>,
    /// C/C++ packages the project uses (spec section 8), restored with one
    /// command on a fresh clone. vcpkg ports are also in `vcpkg.json`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<Dependency>,
    /// Assembly packages from the asm registry (`asmPackages`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asm_packages: Vec<AsmPackageRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dependency {
    /// Display name (catalog id or package name).
    pub name: String,
    /// `msys2` or `vcpkg`.
    pub source: String,
    /// MSYS2 package pattern (`{prefix}-boost`) or vcpkg port name.
    pub package: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsmPackageRef {
    pub name: String,
    pub version: String,
}

/// Read, change and write `opcode.project.json`, keeping unknown fields.
pub fn update_project_file(
    root: &Path,
    change: impl FnOnce(&mut ProjectFile),
) -> Result<(), String> {
    let path = root.join(PROJECT_FILE);
    let mut raw: serde_json::Value = match std::fs::read_to_string(&path) {
        Ok(t) => serde_json::from_str(t.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("{PROJECT_FILE}: {e}"))?,
        Err(_) => serde_json::json!({}),
    };
    let mut pf: ProjectFile =
        serde_json::from_value(raw.clone()).map_err(|e| format!("{PROJECT_FILE}: {e}"))?;
    change(&mut pf);
    let new = serde_json::to_value(&pf).map_err(|e| e.to_string())?;
    // Known fields from the struct, everything else as it was.
    if let (Some(obj), Some(n)) = (raw.as_object_mut(), new.as_object()) {
        for k in [
            "template",
            "gasSyntax",
            "architectures",
            "run",
            "dependencies",
            "asmPackages",
        ] {
            match n.get(k) {
                Some(v) => {
                    obj.insert(k.to_string(), v.clone());
                }
                None => {
                    obj.remove(k);
                }
            }
        }
    }
    let text = serde_json::to_string_pretty(&raw).map_err(|e| e.to_string())? + "\n";
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))
}

/// How to start the program (spec section 6 "run/debug profiles").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunProfile {
    pub name: String,
    /// CMake executable target; its artifact is the program.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// Explicit program; `${buildDir}`, `${workspaceFolder}` and
    /// `${target:<name>}` are expanded. Wins over `target`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    /// Working directory (default: the workspace folder).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    /// Only offered for these architectures (empty = all).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub arch: Vec<String>,
    /// Runs another profile first (e.g. a server before its client).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub root: PathBuf,
    pub kind: ProjectKind,
    pub file: ProjectFile,
    /// `CMakePresets.json` exists.
    pub has_presets: bool,
    /// Problems reading `opcode.project.json` (shown, never fatal).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_error: Option<String>,
}

pub fn detect(root: &Path) -> Project {
    let kind = if root.join("CMakeLists.txt").is_file() {
        ProjectKind::Cmake
    } else if ["Makefile", "makefile", "GNUmakefile"]
        .iter()
        .any(|m| root.join(m).is_file())
    {
        ProjectKind::Makefile
    } else {
        ProjectKind::None
    };
    let (file, file_error) = match std::fs::read_to_string(root.join(PROJECT_FILE)) {
        Ok(text) => match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
            Ok(f) => (f, None),
            Err(e) => (ProjectFile::default(), Some(format!("{PROJECT_FILE}: {e}"))),
        },
        Err(_) => (ProjectFile::default(), None),
    };
    Project {
        root: root.to_path_buf(),
        kind,
        file,
        has_presets: root.join("CMakePresets.json").is_file(),
        file_error,
    }
}

/// `x64` + `RelWithDebInfo` → `x64-relwithdebinfo`.
pub fn preset_name(arch: &str, config: &str) -> String {
    format!("{arch}-{}", config.to_ascii_lowercase())
}

/// `build/<preset>` (ADR-011 §2), the same folder the generated presets use.
pub fn build_dir(root: &Path, arch: &str, config: &str) -> PathBuf {
    root.join("build").join(preset_name(arch, config))
}

/// Run profiles offered for `arch`, plus a default one per executable when
/// the project file names none.
pub fn run_profiles(file: &ProjectFile, arch: &str, executables: &[String]) -> Vec<RunProfile> {
    let mut list: Vec<RunProfile> = file
        .run
        .iter()
        .filter(|p| p.arch.is_empty() || p.arch.iter().any(|a| a == arch))
        .cloned()
        .collect();
    if list.is_empty() {
        list = executables
            .iter()
            .map(|t| RunProfile {
                name: t.clone(),
                target: Some(t.clone()),
                ..Default::default()
            })
            .collect();
    }
    list
}

/// Expand `${buildDir}`, `${workspaceFolder}` and `${target:<name>}`.
pub fn expand(
    text: &str,
    root: &Path,
    build: &Path,
    targets: &BTreeMap<String, PathBuf>,
) -> String {
    let mut out = text
        .replace("${workspaceFolder}", &root.display().to_string())
        .replace("${buildDir}", &build.display().to_string());
    while let Some(start) = out.find("${target:") {
        let Some(end) = out[start..].find('}') else {
            break;
        };
        let name = &out[start + 9..start + end];
        let value = targets
            .get(name)
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        out.replace_range(start..start + end + 1, &value);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("opcode-project-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn detects_kinds_and_tolerates_a_broken_project_file() {
        let d = temp("kinds");
        assert_eq!(detect(&d).kind, ProjectKind::None);
        std::fs::write(d.join("Makefile"), "all:\n").unwrap();
        assert_eq!(detect(&d).kind, ProjectKind::Makefile);
        std::fs::write(d.join("CMakeLists.txt"), "").unwrap();
        std::fs::write(d.join(PROJECT_FILE), "{ broken").unwrap();
        let p = detect(&d);
        assert_eq!(p.kind, ProjectKind::Cmake);
        assert!(p.file_error.is_some());
        std::fs::write(
            d.join(PROJECT_FILE),
            r#"{ "gasSyntax": "att", "run": [{ "name": "App", "target": "app", "arch": ["x64"] }] }"#,
        )
        .unwrap();
        let p = detect(&d);
        assert_eq!(p.file.gas_syntax.as_deref(), Some("att"));
        assert_eq!(run_profiles(&p.file, "x64", &[]).len(), 1);
        // x86: the project's profile does not apply; defaults come from targets.
        assert_eq!(
            run_profiles(&p.file, "x86", &["app".into()])[0]
                .target
                .as_deref(),
            Some("app")
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn names_and_expansion() {
        assert_eq!(preset_name("x64", "RelWithDebInfo"), "x64-relwithdebinfo");
        let root = Path::new(r"C:\p");
        let build = build_dir(root, "x86", "Debug");
        assert_eq!(build, PathBuf::from(r"C:\p\build\x86-debug"));
        let targets = BTreeMap::from([(
            "app".to_string(),
            PathBuf::from(r"C:\p\build\x86-debug\app.exe"),
        )]);
        assert_eq!(
            expand(
                "${target:app} in ${workspaceFolder} ${target:none}.",
                root,
                &build,
                &targets
            ),
            r"C:\p\build\x86-debug\app.exe in C:\p ."
        );
    }
}
