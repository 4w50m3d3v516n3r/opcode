//! Settings: schema-validated, layered (defaults → user), persisted as a flat
//! JSON object (`{"workbench.colorTheme": "opcode-dark"}`).
//!
//! An invalid user file never stops the app: bad values are reported as
//! diagnostics and ignored, and the rest still applies.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("unknown setting '{0}'")]
    Unknown(String),
    #[error("invalid value for '{0}': {1}")]
    Invalid(String, String),
    #[error("could not write settings: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub key: Option<String>,
    pub message: String,
}

/// The settings that belong to the core itself. Plugins add theirs through
/// `contributes.configuration`.
pub fn core_schema() -> Map<String, Value> {
    let v = json!({
        "workbench.colorTheme": {
            "type": "string", "default": "opcode-dark",
            "description": "Id of the active color theme."
        },
        "updates.endpoint": {
            "type": "string", "default": "",
            "description": "Where Opcode looks for updates (a latest.json URL, https). Empty: no update checks."
        },
        "updates.checkOnStartup": {
            "type": "boolean", "default": true,
            "description": "Check for updates when Opcode starts (only when updates.endpoint is set)."
        },
        "keyboard.keymap": {
            "enum": ["default", "visual-studio", "vscode"], "default": "default",
            "description": "Keyboard shortcut preset: Opcode's defaults, Visual Studio-style or VS Code-style."
        },
        "keyboard.bindings": {
            "type": "array", "default": [],
            "description": "Your own keybindings, applied after the preset: { key, command, args? }; an empty key unbinds the command; command '-x' unbinds that key from x. Edit them in Keyboard Shortcuts."
        },
        "workbench.autoHighContrast": {
            "type": "boolean", "default": true,
            "description": "Use the High Contrast theme while Windows high contrast is on."
        },
        "workbench.reducedMotion": {
            "enum": ["system", "on", "off"], "default": "system",
            "description": "Reduce UI animation. 'system' follows the Windows setting."
        },
        "workbench.layout": {
            "type": "object", "default": {},
            "description": "Window layout while not debugging. Managed by the UI.", "x-hidden": true
        },
        "workbench.layoutDebug": {
            "type": "object", "default": {},
            "description": "Window layout while debugging. Managed by the UI.", "x-hidden": true
        },
        "workbench.toolbars": {
            "type": "object", "default": { "standard": true, "build": true, "debug": true },
            "description": "Which toolbars show under the menu bar (View > Toolbars).", "x-hidden": true
        },
        "window.material": {
            "enum": ["mica", "acrylic", "none"], "default": "mica",
            "description": "Window backdrop material (Windows 11)."
        },
        "window.zoom": {
            "type": "number", "minimum": 50, "maximum": 300, "default": 100,
            "description": "UI zoom in percent."
        },
        "ui.language": {
            "enum": ["system", "en", "de"], "default": "system",
            "description": "Language of the interface. 'system' follows Windows; texts without a translation stay English."
        },
        "ui.fontFamily": {
            "type": "string", "default": "\"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif",
            "description": "Font used for the IDE's interface."
        },
        "ui.fontSize": {
            "type": "number", "minimum": 9, "maximum": 24, "default": 13,
            "description": "Interface font size in pixels."
        },
        "editor.fontFamily": {
            "type": "string", "default": "\"JetBrains Mono\", \"Cascadia Code\", Consolas, monospace",
            "description": "Font used for code. JetBrains Mono is bundled with Opcode."
        },
        "editor.fontSize": {
            "type": "number", "minimum": 8, "maximum": 40, "default": 14,
            "description": "Code font size in pixels."
        },
        "editor.fontLigatures": {
            "type": "boolean", "default": true,
            "description": "Enable programming ligatures in code fonts that support them."
        },
        "build.configuration": {
            "enum": ["Debug", "Release", "RelWithDebInfo", "MinSizeRel"], "default": "Debug",
            "description": "Active build configuration."
        },
        "editor.minimap": {
            "type": "boolean", "default": true,
            "description": "Show the minimap next to the editor."
        },
        "editor.wordWrap": {
            "enum": ["off", "on", "bounded"], "default": "off",
            "description": "How long lines wrap."
        },
        "editor.tabSize": {
            "type": "integer", "minimum": 1, "maximum": 16, "default": 4,
            "description": "Spaces per tab stop."
        },
        "editor.renderWhitespace": {
            "enum": ["none", "boundary", "selection", "all"], "default": "selection",
            "description": "When to draw whitespace characters."
        },
        "files.exclude": {
            "type": "array", "items": { "type": "string" }, "default": [".git"],
            "description": "File and folder names hidden in the Explorer."
        },
        "files.autoSave": {
            "enum": ["off", "afterDelay", "onFocusChange"], "default": "off",
            "description": "Save dirty editors automatically."
        },
        "workspace.lastFolder": {
            "type": "string", "default": "",
            "description": "Folder reopened at startup.", "x-hidden": true
        },
        "terminal.shell": {
            "type": "string", "default": "",
            "description": "Shell executable for new terminals. Empty: PowerShell 7, then Windows PowerShell, then cmd."
        },
        "toolchains.showSetupOnStartup": {
            "type": "boolean", "default": true,
            "description": "Open Toolchain Setup at startup while no validated toolchain exists."
        },
        "toolchains.msys2Root": {
            "type": "string", "default": "C:\\msys64",
            "description": "MSYS2 installation folder. Toolchain setup (M2) detects and validates it."
        },
        "debug.justMyCode": {
            "type": "boolean", "default": true,
            "description": "Step over code in the toolchain's headers and libraries (the C++ standard library, the MinGW runtime)."
        },
        "debug.externalConsole": {
            "type": "boolean", "default": false,
            "description": "Run the debugged program in its own console window (for keyboard input). Otherwise its output appears in the Debug Console."
        },
        "debug.disassemblyFlavor": {
            "enum": ["intel", "att"], "default": "intel",
            "description": "Syntax of the disassembly view."
        },
        "build.architecture": {
            "enum": ["x64", "x86"], "default": "x64",
            "description": "Active target architecture."
        },
        "refactor.excludedDirs": {
            "type": "array", "items": { "type": "string" }, "default": ["third_party", "external", "vendor"],
            "description": "Folders refactorings never change: a name matches a folder of that name anywhere in the project, a path with a slash (libs/zlib) a folder from the project root."
        },
        "refactor.verification": {
            "type": "object", "default": {},
            "description": "Verification per refactoring kind, overriding the defaults: for example { \"rename\": \"test\" }. Levels: parse, build, test."
        },
        "refactor.verifyAfterApply": {
            "type": "boolean", "default": true,
            "description": "After a refactoring at the build or test level, save the changed files, build (and run ctest) and offer to roll back on a new failure."
        },
        "refactor.checkpointFiles": {
            "type": "number", "default": 5,
            "description": "Offer a git checkpoint (stash entry or WIP commit) before refactorings that change at least this many files while the working tree has uncommitted changes. 0: never."
        },
        "packages.vcpkgRoot": {
            "type": "string", "default": "",
            "description": "vcpkg folder. Empty: %LOCALAPPDATA%\\Opcode\\vcpkg (installed on demand)."
        },
        "packages.vcpkgLinkage": {
            "enum": ["dynamic", "static"], "default": "dynamic",
            "description": "Build vcpkg ports as DLLs (x64-mingw-dynamic) or static libraries (x64-mingw-static)."
        },
        "claude.path": {
            "type": "string", "default": "",
            "description": "Path to Claude Code (claude.exe). Empty: PATH, then %USERPROFILE%\\.local\\bin."
        },
        "claude.model": {
            "type": "string", "default": "",
            "description": "Model for Claude sessions (claude --model). Empty: Claude Code's default."
        },
        "claude.launcher": {
            "type": "array", "default": [], "x-hidden": true,
            "description": "Program and leading arguments that start Claude Code instead of claude.path (tests)."
        },
        "plugins.trustedPublishers": {
            "type": "array", "default": [],
            "description": "Ed25519 public keys (hex) of plugin publishers you trust. Packages they signed install as verified."
        },
        "plugins.disabled": {
            "type": "array", "default": [],
            "description": "Ids of plugins that are not loaded."
        },
        "packages.asmRegistries": {
            "type": "array", "default": [],
            "description": "More assembly package index URLs (https) or files, after Opcode's bundled registry."
        }
    });
    match v {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

pub struct Settings {
    path: PathBuf,
    /// key → property schema
    schema: BTreeMap<String, Value>,
    validators: HashMap<String, jsonschema::Validator>,
    /// Raw user file contents, including keys we currently ignore.
    user: Map<String, Value>,
    diagnostics: Vec<Diagnostic>,
}

impl Settings {
    /// Load the user file (missing file = empty). Never fails.
    pub fn load(path: impl Into<PathBuf>, schema: Map<String, Value>) -> Self {
        let path = path.into();
        let mut diagnostics = Vec::new();
        let user = match crate::read_json_text(&path) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(Value::Object(m)) => m,
                Ok(_) => {
                    diagnostics.push(Diagnostic {
                        key: None,
                        message: "settings.json must contain a JSON object".into(),
                    });
                    Map::new()
                }
                Err(e) => {
                    diagnostics.push(Diagnostic {
                        key: None,
                        message: format!("settings.json is not valid JSON: {e}"),
                    });
                    Map::new()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
            Err(e) => {
                diagnostics.push(Diagnostic {
                    key: None,
                    message: format!("could not read settings.json: {e}"),
                });
                Map::new()
            }
        };
        let mut s = Self {
            path,
            schema: BTreeMap::new(),
            validators: HashMap::new(),
            user,
            diagnostics,
        };
        s.add_schema(schema);
        s
    }

    /// Add property schemas (core or a plugin's `contributes.configuration`).
    /// Returns diagnostics for properties that could not be added.
    pub fn add_schema(&mut self, props: Map<String, Value>) -> Vec<Diagnostic> {
        let mut problems = Vec::new();
        for (key, prop) in props {
            match crate::compile_schema(&prop) {
                Ok(v) => {
                    self.validators.insert(key.clone(), v);
                    self.schema.insert(key, prop);
                }
                Err(e) => problems.push(Diagnostic {
                    key: Some(key),
                    message: format!("invalid schema: {e}"),
                }),
            }
        }
        self.revalidate();
        problems
    }

    pub fn remove_schema_keys<'a>(&mut self, keys: impl IntoIterator<Item = &'a String>) {
        for k in keys {
            self.schema.remove(k);
            self.validators.remove(k);
        }
        self.revalidate();
    }

    fn revalidate(&mut self) {
        self.diagnostics.retain(|d| d.key.is_none());
        for (key, value) in &self.user {
            match self.validators.get(key) {
                None => {}
                Some(v) => {
                    if let Some(err) = crate::validation_errors(v, value) {
                        self.diagnostics.push(Diagnostic {
                            key: Some(key.clone()),
                            message: format!("ignored invalid value: {err}"),
                        });
                    }
                }
            }
        }
    }

    fn default_of(&self, key: &str) -> Value {
        self.schema
            .get(key)
            .and_then(|p| p.get("default"))
            .cloned()
            .unwrap_or(Value::Null)
    }

    fn user_value_if_valid(&self, key: &str) -> Option<&Value> {
        let value = self.user.get(key)?;
        let validator = self.validators.get(key)?;
        validator.is_valid(value).then_some(value)
    }

    /// Effective value: valid user value, else the schema default.
    pub fn get(&self, key: &str) -> Option<Value> {
        if !self.schema.contains_key(key) {
            return None;
        }
        Some(
            self.user_value_if_valid(key)
                .cloned()
                .unwrap_or_else(|| self.default_of(key)),
        )
    }

    /// All effective values for known keys.
    pub fn effective(&self) -> Map<String, Value> {
        self.schema
            .keys()
            .map(|k| (k.clone(), self.get(k).unwrap_or(Value::Null)))
            .collect()
    }

    /// Full JSON Schema of all known settings.
    pub fn schema(&self) -> Value {
        json!({ "type": "object", "properties": self.schema })
    }

    pub fn diagnostics(&self) -> &[Diagnostic] {
        &self.diagnostics
    }

    /// Set (`Some`) or reset (`None`) a user value, validate and persist.
    /// Returns the new effective value.
    pub fn set(&mut self, key: &str, value: Option<Value>) -> Result<Value, SettingsError> {
        let validator = self
            .validators
            .get(key)
            .ok_or_else(|| SettingsError::Unknown(key.to_string()))?;
        match value {
            Some(v) => {
                if let Some(err) = crate::validation_errors(validator, &v) {
                    return Err(SettingsError::Invalid(key.to_string(), err));
                }
                self.user.insert(key.to_string(), v);
            }
            None => {
                self.user.remove(key);
            }
        }
        self.diagnostics.retain(|d| d.key.as_deref() != Some(key));
        self.persist()?;
        Ok(self.get(key).unwrap_or(Value::Null))
    }

    fn persist(&self) -> std::io::Result<()> {
        write_atomic(
            &self.path,
            serde_json::to_string_pretty(&self.user)?.as_bytes(),
        )
    }
}

/// Write to a sibling temp file, then rename over the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("opcode-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("settings.json")
    }

    #[test]
    fn defaults_apply_when_file_missing() {
        let s = Settings::load(temp_file("defaults"), core_schema());
        assert_eq!(s.get("workbench.colorTheme"), Some(json!("opcode-dark")));
        assert!(s.diagnostics().is_empty());
    }

    #[test]
    fn invalid_values_are_ignored_with_diagnostic() {
        let path = temp_file("invalid");
        std::fs::write(
            &path,
            r#"{"editor.fontSize": "huge", "ui.fontSize": 15, "someone.else": 1}"#,
        )
        .unwrap();
        let s = Settings::load(&path, core_schema());
        assert_eq!(s.get("editor.fontSize"), Some(json!(14)));
        assert_eq!(s.get("ui.fontSize"), Some(json!(15)));
        assert_eq!(s.diagnostics().len(), 1);
        assert_eq!(s.diagnostics()[0].key.as_deref(), Some("editor.fontSize"));
    }

    #[test]
    fn broken_json_does_not_fail() {
        let path = temp_file("broken");
        std::fs::write(&path, "{ not json").unwrap();
        let s = Settings::load(&path, core_schema());
        assert_eq!(s.get("build.architecture"), Some(json!("x64")));
        assert_eq!(s.diagnostics().len(), 1);
    }

    #[test]
    fn set_validates_and_persists() {
        let path = temp_file("persist");
        let mut s = Settings::load(&path, core_schema());
        assert!(matches!(
            s.set("build.architecture", Some(json!("arm64"))),
            Err(SettingsError::Invalid(..))
        ));
        assert!(matches!(
            s.set("no.such.key", Some(json!(1))),
            Err(SettingsError::Unknown(_))
        ));
        assert_eq!(
            s.set("build.architecture", Some(json!("x86"))).unwrap(),
            json!("x86")
        );

        let reloaded = Settings::load(&path, core_schema());
        assert_eq!(reloaded.get("build.architecture"), Some(json!("x86")));

        let mut reloaded = reloaded;
        assert_eq!(
            reloaded.set("build.architecture", None).unwrap(),
            json!("x64")
        );
    }

    #[test]
    fn plugin_schema_extends_and_keeps_unknown_user_keys() {
        let path = temp_file("plugin");
        std::fs::write(&path, r#"{"hello.greeting": "hi"}"#).unwrap();
        let mut s = Settings::load(&path, core_schema());
        assert_eq!(s.get("hello.greeting"), None);
        let props = json!({"hello.greeting": {"type": "string", "default": "hello"}});
        s.add_schema(props.as_object().unwrap().clone());
        assert_eq!(s.get("hello.greeting"), Some(json!("hi")));
        // Writing another key must not drop the plugin's value from the file.
        s.set("ui.fontSize", Some(json!(12))).unwrap();
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(raw["hello.greeting"], json!("hi"));
    }
}
