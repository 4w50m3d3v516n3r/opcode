use std::path::PathBuf;

/// Well-known locations. `OPCODE_HOME` overrides the roaming root (tests use
/// it so they never touch the real profile); logs then live under it too.
#[derive(Debug, Clone)]
pub struct AppPaths {
    pub home: PathBuf,
    pub settings_file: PathBuf,
    pub user_plugins: PathBuf,
    /// Plugin development workspaces ("New Plugin with Claude", ADR-013).
    pub dev_plugins: PathBuf,
    pub logs: PathBuf,
}

impl AppPaths {
    pub fn from_env() -> Self {
        if let Some(home) = std::env::var_os("OPCODE_HOME") {
            let home = PathBuf::from(home);
            return Self::rooted(home.clone(), home.join("logs"));
        }
        let roaming = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| roaming.clone());
        Self::rooted(roaming.join("Opcode"), local.join("Opcode").join("logs"))
    }

    pub fn rooted(home: PathBuf, logs: PathBuf) -> Self {
        Self {
            settings_file: home.join("settings.json"),
            user_plugins: home.join("plugins"),
            dev_plugins: home.join("plugins-dev"),
            home,
            logs,
        }
    }
}
