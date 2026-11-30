//! Environments: where tools come from, and the variables builds and probes
//! run with (ADR-009 §2).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Subsystem {
    Ucrt64,
    Mingw32,
}

impl Subsystem {
    pub fn dir(self) -> &'static str {
        match self {
            Self::Ucrt64 => "ucrt64",
            Self::Mingw32 => "mingw32",
        }
    }
    pub fn msystem(self) -> &'static str {
        match self {
            Self::Ucrt64 => "UCRT64",
            Self::Mingw32 => "MINGW32",
        }
    }
    pub fn package_prefix(self) -> &'static str {
        match self {
            Self::Ucrt64 => "mingw-w64-ucrt-x86_64",
            Self::Mingw32 => "mingw-w64-i686",
        }
    }
    pub fn arch(self) -> &'static str {
        match self {
            Self::Ucrt64 => "x64",
            Self::Mingw32 => "x86",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EnvKind {
    Msys2 {
        root: PathBuf,
        subsystem: Subsystem,
    },
    /// A MinGW-w64/WinLibs folder (its `bin` holds gcc).
    Standalone {
        bin: PathBuf,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub label: String,
    #[serde(flatten)]
    pub kind: EnvKind,
}

/// Variables that would let another toolchain's headers/libraries leak in (Q19).
pub const FOREIGN_VARS: &[&str] = &[
    "C_INCLUDE_PATH",
    "CPLUS_INCLUDE_PATH",
    "CPATH",
    "OBJC_INCLUDE_PATH",
    "LIBRARY_PATH",
    "GCC_EXEC_PREFIX",
    "COMPILER_PATH",
];

impl Environment {
    pub fn msys2(root: &Path, subsystem: Subsystem) -> Self {
        Self {
            id: format!("msys2:{}:{}", root.display(), subsystem.dir()),
            label: format!("MSYS2 {} ({})", subsystem.msystem(), root.display()),
            kind: EnvKind::Msys2 {
                root: root.to_path_buf(),
                subsystem,
            },
        }
    }

    pub fn standalone(bin: &Path) -> Self {
        Self {
            id: format!("standalone:{}", bin.display()),
            label: format!("MinGW-w64 ({})", bin.parent().unwrap_or(bin).display()),
            kind: EnvKind::Standalone {
                bin: bin.to_path_buf(),
            },
        }
    }

    pub fn bin_dirs(&self) -> Vec<PathBuf> {
        match &self.kind {
            EnvKind::Msys2 { root, subsystem } => vec![root.join(subsystem.dir()).join("bin")],
            EnvKind::Standalone { bin } => vec![bin.clone()],
        }
    }

    pub fn msys2_root(&self) -> Option<&Path> {
        match &self.kind {
            EnvKind::Msys2 { root, .. } => Some(root),
            EnvKind::Standalone { .. } => None,
        }
    }

    /// Target architecture: `x64` or `x86`. Standalone folders are recognised
    /// by their triplet-prefixed compiler (`i686-w64-mingw32-gcc.exe`).
    pub fn arch(&self) -> &'static str {
        match &self.kind {
            EnvKind::Msys2 { subsystem, .. } => subsystem.arch(),
            EnvKind::Standalone { bin } => {
                if bin.join("i686-w64-mingw32-gcc.exe").is_file() {
                    "x86"
                } else {
                    "x64"
                }
            }
        }
    }

    pub fn subsystem(&self) -> Option<Subsystem> {
        match &self.kind {
            EnvKind::Msys2 { subsystem, .. } => Some(*subsystem),
            EnvKind::Standalone { .. } => None,
        }
    }

    /// `pacman.exe` of this MSYS2 installation.
    pub fn pacman(&self) -> Option<PathBuf> {
        self.msys2_root()
            .map(|r| r.join("usr").join("bin").join("pacman.exe"))
            .filter(|p| p.is_file())
    }

    /// Package name for a tool's `msys2Package` pattern in this environment.
    pub fn package(&self, pattern: &str) -> Option<String> {
        self.subsystem()
            .map(|s| pattern.replace("{prefix}", s.package_prefix()))
    }

    /// Full variable set for processes run in this environment: its bin
    /// folders (plus `extra` tool folders) first, then the system PATH
    /// entries; foreign compiler variables removed.
    pub fn variables(&self, extra: &[PathBuf]) -> Vec<(String, Option<String>)> {
        let mut path: Vec<PathBuf> = self.bin_dirs();
        for e in extra {
            if !path.contains(e) {
                path.push(e.clone());
            }
        }
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        for p in [
            PathBuf::from(&system_root).join("System32"),
            PathBuf::from(&system_root),
            PathBuf::from(&system_root).join("System32").join("Wbem"),
            PathBuf::from(&system_root)
                .join("System32")
                .join("WindowsPowerShell")
                .join("v1.0"),
        ] {
            path.push(p);
        }
        let joined = std::env::join_paths(&path)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut vars = vec![("PATH".to_string(), Some(joined))];
        if let Some(s) = self.subsystem() {
            vars.push(("MSYSTEM".into(), Some(s.msystem().into())));
        }
        for v in FOREIGN_VARS {
            vars.push(((*v).to_string(), None));
        }
        vars
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msys2_environment_layout() {
        let e = Environment::msys2(Path::new(r"C:\msys64"), Subsystem::Ucrt64);
        assert_eq!(e.bin_dirs(), vec![PathBuf::from(r"C:\msys64\ucrt64\bin")]);
        assert_eq!(
            e.package("{prefix}-gcc").as_deref(),
            Some("mingw-w64-ucrt-x86_64-gcc")
        );
        let x86 = Environment::msys2(Path::new(r"C:\msys64"), Subsystem::Mingw32);
        assert_eq!(
            x86.package("{prefix}-nasm").as_deref(),
            Some("mingw-w64-i686-nasm")
        );
    }

    #[test]
    fn variables_put_env_first_and_remove_foreign_includes() {
        let e = Environment::msys2(Path::new(r"C:\msys64"), Subsystem::Ucrt64);
        let vars = e.variables(&[PathBuf::from(r"C:\Program Files\NASM")]);
        let path = vars
            .iter()
            .find(|(k, _)| k == "PATH")
            .unwrap()
            .1
            .clone()
            .unwrap();
        assert!(
            path.starts_with(r"C:\msys64\ucrt64\bin;C:\Program Files\NASM;"),
            "{path}"
        );
        assert!(
            !path.to_lowercase().contains("scoop"),
            "user PATH must not leak in"
        );
        assert!(vars.contains(&("C_INCLUDE_PATH".into(), None)));
        assert!(vars.contains(&("MSYSTEM".into(), Some("UCRT64".into()))));
    }

    #[test]
    fn standalone_has_no_packages() {
        let e = Environment::standalone(Path::new(r"C:\mingw64\bin"));
        assert_eq!(e.package("{prefix}-gcc"), None);
        assert!(e.pacman().is_none());
    }
}
