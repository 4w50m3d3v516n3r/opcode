//! Plugin discovery: read and validate `plugin.json` manifests without running
//! any plugin code (ADR-003).

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::commands::{CommandDescriptor, Owner};

static MANIFEST_SCHEMA: &str = include_str!("../../../plugin-api/schema/plugin.schema.json");

fn manifest_validator() -> &'static jsonschema::Validator {
    static V: OnceLock<jsonschema::Validator> = OnceLock::new();
    V.get_or_init(|| {
        let schema: Value =
            serde_json::from_str(MANIFEST_SCHEMA).expect("plugin.schema.json is valid JSON");
        crate::compile_schema(&schema).expect("plugin.schema.json is a valid schema")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandContribution {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args_schema: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeybindingContribution {
    pub command: String,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeContribution {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigurationContribution {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub properties: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageServerContribution {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub languages: Vec<String>,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub search_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_setting: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initialization_options: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_hint: Option<String>,
    #[serde(default)]
    pub disabled_features: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributes {
    #[serde(default)]
    pub language_servers: Vec<LanguageServerContribution>,
    #[serde(default)]
    pub commands: Vec<CommandContribution>,
    #[serde(default)]
    pub keybindings: Vec<KeybindingContribution>,
    #[serde(default)]
    pub themes: Vec<ThemeContribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configuration: Option<ConfigurationContribution>,
    /// Contribution points this core version does not know yet.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui: Option<String>,
    #[serde(default)]
    pub activation_events: Vec<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub dependencies: BTreeMap<String, String>,
    #[serde(default)]
    pub contributes: Contributes,
}

impl PluginManifest {
    /// Command descriptors for the commands this plugin declares.
    pub fn command_descriptors(&self) -> Vec<CommandDescriptor> {
        self.contributes
            .commands
            .iter()
            .map(|c| CommandDescriptor {
                id: c.id.clone(),
                title: c.title.clone(),
                category: c.category.clone().or_else(|| Some(self.name.clone())),
                description: c.description.clone(),
                args_schema: c.args_schema.clone(),
                owner: Owner::Plugin {
                    plugin: self.id.clone(),
                },
            })
            .collect()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPlugin {
    pub manifest: PluginManifest,
    pub dir: PathBuf,
    pub bundled: bool,
    /// Where it was found: bundled, installed by the user, or a development
    /// workspace (`plugins-dev`, ADR-013).
    pub source: PluginSource,
    /// Non-fatal problems (deprecated API range, ...).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PluginSource {
    Bundled,
    User,
    Dev,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginProblem {
    pub dir: PathBuf,
    pub plugin: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PluginSet {
    pub plugins: Vec<DiscoveredPlugin>,
    pub problems: Vec<PluginProblem>,
}

impl PluginSet {
    pub fn get(&self, id: &str) -> Option<&DiscoveredPlugin> {
        self.plugins.iter().find(|p| p.manifest.id == id)
    }
}

/// Parse and validate one plugin folder.
pub fn load_manifest(dir: &Path, api_version: &semver::Version) -> Result<PluginManifest, String> {
    load_manifest_with_warnings(dir, api_version).map(|(m, _)| m)
}

/// Like [`load_manifest`], also returning non-fatal warnings.
pub fn load_manifest_with_warnings(
    dir: &Path,
    api_version: &semver::Version,
) -> Result<(PluginManifest, Vec<String>), String> {
    let mut warnings = vec![];
    let path = dir.join("plugin.json");
    let text = crate::read_json_text(&path).map_err(|e| format!("cannot read plugin.json: {e}"))?;
    let raw: Value =
        serde_json::from_str(&text).map_err(|e| format!("plugin.json is not valid JSON: {e}"))?;
    if let Some(err) = crate::validation_errors(manifest_validator(), &raw) {
        return Err(format!("plugin.json is invalid: {err}"));
    }
    let manifest: PluginManifest =
        serde_json::from_value(raw).map_err(|e| format!("plugin.json: {e}"))?;

    semver::Version::parse(&manifest.version)
        .map_err(|e| format!("version '{}' is not semver: {e}", manifest.version))?;
    let range = semver::VersionReq::parse(&manifest.engine)
        .map_err(|e| format!("engine '{}' is not a semver range: {e}", manifest.engine))?;
    let compat = semver::Version::parse(crate::COMPAT_API_VERSION).expect("semver");
    if !range.matches(api_version) && range.matches(&compat) && api_version.major == 1 {
        warnings.push(format!(
            "engine '{}' targets the deprecated plugin API {compat}; it still works, but update it to \"^{}.0.0\"",
            manifest.engine, api_version.major
        ));
    } else if !range.matches(api_version) {
        return Err(format!(
            "requires plugin API {} but this Opcode provides {api_version}",
            manifest.engine
        ));
    }
    for (what, rel) in [("main", &manifest.main), ("ui", &manifest.ui)] {
        if let Some(rel) = rel {
            let file = resolve_inside(dir, rel)
                .ok_or_else(|| format!("{what} '{rel}' points outside the plugin"))?;
            if !file.is_file() {
                return Err(format!("{what} file '{rel}' does not exist"));
            }
        }
    }
    for theme in &manifest.contributes.themes {
        if resolve_inside(dir, &theme.path).is_none_or(|p| !p.is_file()) {
            return Err(format!(
                "theme '{}' file '{}' does not exist",
                theme.id, theme.path
            ));
        }
    }
    let declared: Vec<&str> = manifest
        .contributes
        .commands
        .iter()
        .map(|c| c.id.as_str())
        .collect();
    for kb in &manifest.contributes.keybindings {
        // Keybindings may target any command, but a typo against the plugin's
        // own namespace is almost always a bug worth reporting.
        if kb.command.starts_with(&format!("{}.", manifest.id))
            && !declared.contains(&kb.command.as_str())
        {
            return Err(format!(
                "keybinding targets undeclared command '{}'",
                kb.command
            ));
        }
    }
    Ok((manifest, warnings))
}

/// Discover plugins in `roots` (`(dir, bundled)`), in order. The first plugin
/// with a given id wins; later duplicates are reported.
pub fn discover(roots: &[(PathBuf, PluginSource)], api_version: &str) -> PluginSet {
    let api = semver::Version::parse(api_version).expect("API_VERSION is semver");
    let mut set = PluginSet::default();
    for (root, source) in roots {
        let Ok(read) = std::fs::read_dir(root) else {
            continue;
        };
        let mut dirs: Vec<PathBuf> = read
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        for dir in dirs {
            if !dir.join("plugin.json").is_file() {
                continue;
            }
            match load_manifest_with_warnings(&dir, &api) {
                Ok((manifest, warnings)) => {
                    if set.get(&manifest.id).is_some() {
                        set.problems.push(PluginProblem {
                            plugin: Some(manifest.id.clone()),
                            message: format!("duplicate plugin id '{}' ignored", manifest.id),
                            dir,
                        });
                    } else {
                        set.plugins.push(DiscoveredPlugin {
                            manifest,
                            dir,
                            bundled: *source == PluginSource::Bundled,
                            source: *source,
                            warnings,
                        });
                    }
                }
                Err(message) => set.problems.push(PluginProblem {
                    plugin: dir.file_name().map(|n| n.to_string_lossy().into_owned()),
                    dir,
                    message,
                }),
            }
        }
    }
    set
}

/// Join `rel` onto `root`, refusing anything that could escape it
/// (absolute paths, `..`, drive prefixes).
pub fn resolve_inside(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel = Path::new(rel);
    let mut out = root.to_path_buf();
    for c in rel.components() {
        match c {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    (out != root).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("opcode-plugins-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_plugin(root: &Path, folder: &str, manifest: &str, files: &[&str]) {
        let dir = root.join(folder);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("plugin.json"), manifest).unwrap();
        for f in files {
            let p = dir.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "").unwrap();
        }
    }

    #[test]
    fn discovers_valid_and_reports_invalid() {
        let root = tmp_root("mixed");
        write_plugin(
            &root,
            "good",
            r#"{"id":"good","name":"Good","version":"1.0.0","engine":"^0.1.0","main":"main.js",
               "activationEvents":["onCommand:good.run"],
               "contributes":{"commands":[{"id":"good.run","title":"Run"}]}}"#,
            &["main.js"],
        );
        write_plugin(
            &root,
            "nomain",
            r#"{"id":"nomain","name":"x","version":"1.0.0","engine":"^0.1.0","main":"gone.js"}"#,
            &[],
        );
        write_plugin(
            &root,
            "engine",
            r#"{"id":"engine","name":"x","version":"1.0.0","engine":"^9.0.0"}"#,
            &[],
        );
        write_plugin(
            &root,
            "schema",
            r#"{"id":"Bad Id","name":"x","version":"1.0.0","engine":"^0.1.0"}"#,
            &[],
        );
        write_plugin(
            &root,
            "escape",
            r#"{"id":"escape","name":"x","version":"1.0.0","engine":"^0.1.0","main":"../x.js"}"#,
            &[],
        );

        let set = discover(&[(root, PluginSource::Bundled)], "0.1.0");
        assert_eq!(set.plugins.len(), 1);
        assert_eq!(set.plugins[0].manifest.id, "good");
        let cmds = set.plugins[0].manifest.command_descriptors();
        assert_eq!(
            cmds[0].owner,
            Owner::Plugin {
                plugin: "good".into()
            }
        );
        assert_eq!(set.problems.len(), 4, "{:#?}", set.problems);
    }

    #[test]
    fn accepts_utf8_bom() {
        let root = tmp_root("bom");
        write_plugin(
            &root,
            "bom",
            "\u{feff}{\"id\":\"bom\",\"name\":\"x\",\"version\":\"1.0.0\",\"engine\":\"^0.1.0\"}",
            &[],
        );
        let set = discover(&[(root, PluginSource::User)], "0.1.0");
        assert!(set.problems.is_empty(), "{:#?}", set.problems);
        assert!(set.get("bom").is_some());
    }

    #[test]
    fn first_root_wins_on_duplicate_ids() {
        let a = tmp_root("dup-a");
        let b = tmp_root("dup-b");
        let m = r#"{"id":"same","name":"x","version":"1.0.0","engine":"^0.1.0"}"#;
        write_plugin(&a, "same", m, &[]);
        write_plugin(&b, "same", m, &[]);
        let set = discover(
            &[(a, PluginSource::Bundled), (b, PluginSource::User)],
            "0.1.0",
        );
        assert_eq!(set.plugins.len(), 1);
        assert!(set.plugins[0].bundled);
        assert_eq!(set.problems.len(), 1);
    }

    #[test]
    fn resolve_inside_rejects_escapes() {
        let root = Path::new("C:/plugins/p");
        assert!(resolve_inside(root, "main.js").is_some());
        assert!(resolve_inside(root, "./dist/main.js").is_some());
        assert!(resolve_inside(root, "../other/main.js").is_none());
        assert!(resolve_inside(root, "C:/Windows/win.ini").is_none());
        assert!(resolve_inside(root, "/etc/passwd").is_none());
        assert!(resolve_inside(root, "").is_none());
    }

    #[test]
    fn repo_plugins_are_valid() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let set = discover(&[(root, PluginSource::Bundled)], crate::API_VERSION);
        assert!(set.problems.is_empty(), "{:#?}", set.problems);
        assert!(set.get("hello").is_some());
        assert!(set.get("themes-core").is_some());
        for p in &set.plugins {
            assert!(p.warnings.is_empty(), "{}: {:?}", p.manifest.id, p.warnings);
        }
    }

    #[test]
    fn deprecated_api_still_loads_with_a_warning() {
        let root = tmp_root("compat");
        write_plugin(
            &root,
            "old",
            r#"{"id":"old","name":"x","version":"1.0.0","engine":"^0.2.0"}"#,
            &[],
        );
        write_plugin(
            &root,
            "new",
            r#"{"id":"new","name":"x","version":"1.0.0","engine":"^1.0.0"}"#,
            &[],
        );
        write_plugin(
            &root,
            "future",
            r#"{"id":"future","name":"x","version":"1.0.0","engine":"^2.0.0"}"#,
            &[],
        );
        let set = discover(&[(root, PluginSource::Dev)], "1.0.0");
        assert!(set.get("old").unwrap().warnings[0].contains("deprecated"));
        assert!(set.get("new").unwrap().warnings.is_empty());
        assert_eq!(set.get("new").unwrap().source, PluginSource::Dev);
        assert!(!set.get("new").unwrap().bundled);
        assert!(set.get("future").is_none());
        assert_eq!(set.problems.len(), 1);
    }
}
