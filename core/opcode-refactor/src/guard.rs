//! Where a refactoring may write (ADR-017 §3): inside the project, never in
//! toolchain/system headers, vendor directories or build output.

use std::path::{Path, PathBuf};

use crate::paths::{is_within, key};
use crate::plan::Note;

#[derive(Debug, Clone, Default)]
pub struct Guard {
    /// The open folder; `None` blocks every edit.
    pub root: Option<PathBuf>,
    /// Toolchain install roots (system headers), e.g. `C:\msys64`.
    pub protected: Vec<PathBuf>,
    /// Vendor directories: a bare name (`third_party`) matches a directory of
    /// that name at any depth inside the project; a name with a slash
    /// (`libs/vendor`) is a path from the project root.
    pub excluded: Vec<String>,
}

pub const DEFAULT_EXCLUDED: [&str; 3] = ["third_party", "external", "vendor"];

impl Guard {
    /// Why `path` must not be written, or `None`.
    pub fn check(&self, path: &Path) -> Option<Note> {
        let blocked = |code: &str, msg: String| Some(Note::new(code, msg, Some(path)));
        let Some(root) = &self.root else {
            return blocked(
                "noFolder",
                "Open the project folder to refactor its files.".into(),
            );
        };
        if let Some(p) = self.protected.iter().find(|p| is_within(path, p)) {
            return blocked(
                "systemHeader",
                format!(
                    "{} belongs to the toolchain ({}).",
                    path.display(),
                    p.display()
                ),
            );
        }
        if !is_within(path, root) {
            return blocked(
                "outsideProject",
                format!("{} is outside the project folder.", path.display()),
            );
        }
        let rel = key(path)[key(root).len()..]
            .trim_start_matches('\\')
            .to_string();
        let parts: Vec<&str> = rel.split('\\').collect();
        let dirs = &parts[..parts.len().saturating_sub(1)];
        if dirs.first().is_some_and(|d| *d == "build")
            || dirs.iter().any(|d| d.starts_with("cmake-build-"))
        {
            return blocked("generated", format!("{} is build output.", path.display()));
        }
        for ex in &self.excluded {
            let ex = ex.replace('/', "\\").to_lowercase();
            let ex = ex.trim_matches('\\');
            let hit = if ex.contains('\\') {
                rel.starts_with(&format!("{ex}\\"))
            } else {
                dirs.contains(&ex)
            };
            if hit {
                return blocked(
                    "vendor",
                    format!(
                        "{} is in a vendor directory ({ex}); change refactor.excludedDirs to allow it.",
                        path.display()
                    ),
                );
            }
        }
        None
    }
}

/// `[paths] excluded = [...]` from the project's `.opcode/refactor.toml`.
pub fn project_excluded(root: &Path) -> Result<Vec<String>, String> {
    let file = root.join(".opcode").join("refactor.toml");
    let Ok(text) = std::fs::read_to_string(&file) else {
        return Ok(vec![]);
    };
    let v: toml::Value = text
        .parse()
        .map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(v.get("paths")
        .and_then(|p| p.get("excluded"))
        .and_then(toml::Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guard() -> Guard {
        Guard {
            root: Some(PathBuf::from(r"C:\proj")),
            protected: vec![PathBuf::from(r"C:\msys64")],
            excluded: DEFAULT_EXCLUDED
                .iter()
                .map(|s| s.to_string())
                .chain(["libs/zlib".into()])
                .collect(),
        }
    }
    fn code(p: &str) -> Option<String> {
        guard().check(Path::new(p)).map(|n| n.code)
    }

    #[test]
    fn allows_project_files() {
        assert_eq!(code(r"C:\proj\src\main.cpp"), None);
        assert_eq!(code(r"c:/PROJ/include/x.h"), None);
        // A file named like a vendor dir is not a vendor dir.
        assert_eq!(code(r"C:\proj\src\vendor.cpp"), None);
    }

    #[test]
    fn blocks_outside_system_vendor_and_build() {
        assert_eq!(code(r"C:\other\a.c").as_deref(), Some("outsideProject"));
        assert_eq!(
            code(r"C:\msys64\ucrt64\include\stdio.h").as_deref(),
            Some("systemHeader")
        );
        assert_eq!(
            code(r"C:\proj\src\third_party\json.hpp").as_deref(),
            Some("vendor")
        );
        assert_eq!(code(r"C:\proj\libs\zlib\zlib.h").as_deref(), Some("vendor"));
        assert_eq!(code(r"C:\proj\libs\png\png.h"), None);
        assert_eq!(
            code(r"C:\proj\build\x64-debug\gen.h").as_deref(),
            Some("generated")
        );
        let none = Guard::default();
        assert_eq!(none.check(Path::new(r"C:\a.c")).unwrap().code, "noFolder");
    }

    #[test]
    fn reads_project_excludes() {
        let dir = std::env::temp_dir().join(format!("opcode-guard-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".opcode")).unwrap();
        std::fs::write(
            dir.join(".opcode/refactor.toml"),
            "[paths]\nexcluded = [\"deps\", \"src/gen\"]\n",
        )
        .unwrap();
        assert_eq!(project_excluded(&dir).unwrap(), vec!["deps", "src/gen"]);
        std::fs::write(dir.join(".opcode/refactor.toml"), "[paths\n").unwrap();
        assert!(project_excluded(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(project_excluded(&dir).unwrap().is_empty());
    }
}
