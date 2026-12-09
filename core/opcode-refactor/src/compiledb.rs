//! Compilation databases per build configuration (ADR-015 §6).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileDb {
    /// The configuration (`x64-debug`), or `default` for a single database.
    pub config: String,
    /// The `compile_commands.json` file.
    pub path: PathBuf,
}

/// Every configuration's database: `build/<preset>/compile_commands.json`
/// (ADR-011 presets). Without presets: `build/compile_commands.json`, then
/// `compile_commands.json` at the root. (`build/compile_commands.json` is
/// only a copy of the active preset's when presets exist.)
pub fn discover(root: &Path) -> Vec<CompileDb> {
    let build = root.join("build");
    let mut out: Vec<CompileDb> = std::fs::read_dir(&build)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let path = e.path().join("compile_commands.json");
            path.is_file().then(|| CompileDb {
                config: e.file_name().to_string_lossy().into_owned(),
                path,
            })
        })
        .collect();
    out.sort_by(|a, b| a.config.cmp(&b.config));
    if out.is_empty() {
        for p in [
            build.join("compile_commands.json"),
            root.join("compile_commands.json"),
        ] {
            if p.is_file() {
                out.push(CompileDb {
                    config: "default".into(),
                    path: p,
                });
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_presets_then_single_databases() {
        let root = std::env::temp_dir().join(format!("opcode-cdb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        assert!(discover(&root).is_empty());
        std::fs::write(root.join("compile_commands.json"), "[]").unwrap();
        assert_eq!(discover(&root)[0].config, "default");
        for p in ["x86-release", "x64-debug"] {
            std::fs::create_dir_all(root.join("build").join(p)).unwrap();
            std::fs::write(
                root.join("build").join(p).join("compile_commands.json"),
                "[]",
            )
            .unwrap();
        }
        std::fs::create_dir_all(root.join("build/empty")).unwrap();
        std::fs::write(root.join("build/compile_commands.json"), "[]").unwrap();
        let found: Vec<String> = discover(&root).into_iter().map(|d| d.config).collect();
        assert_eq!(found, vec!["x64-debug", "x86-release"]);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
