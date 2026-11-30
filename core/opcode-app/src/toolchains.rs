//! Toolchain service IPC (ADR-009): status, detection, validation probes,
//! installation through the PowerShell scripts, and the environment other
//! services (language servers, terminals) run with.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use opcode_toolchain::detect::{self, EnvReport, Hints};
use opcode_toolchain::model::ToolchainDef;
use opcode_toolchain::store::{self, ConfigStatus, Configs, Preferences, ToolchainConfig};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::state::AppState;

pub const EVT_PROBE: &str = "toolchains://probe";
pub const EVT_INSTALL: &str = "toolchains://install";
pub const EVT_STATUS: &str = "toolchains://status";

pub struct Toolchains {
    pub file: PathBuf,
    pub scripts: PathBuf,
    /// One validated configuration per architecture (Q24).
    configs: RwLock<Configs>,
    reports: Mutex<Vec<EnvReport>>,
    install_pid: Mutex<Option<u32>>,
}

/// The active target architecture (`build.architecture`, title bar selector).
pub fn active_arch(state: &AppState) -> String {
    state
        .settings
        .lock()
        .unwrap()
        .get("build.architecture")
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| "x64".into())
}

impl Toolchains {
    pub fn load(file: PathBuf, scripts: PathBuf) -> Self {
        let scripts = without_verbatim_prefix(scripts);
        let configs = store::load(&file);
        Self {
            file,
            scripts,
            configs: RwLock::new(configs),
            reports: Mutex::new(Vec::new()),
            install_pid: Mutex::new(None),
        }
    }

    pub fn config_for(&self, arch: &str) -> Option<ToolchainConfig> {
        self.configs.read().unwrap().get(arch).cloned()
    }

    /// The configuration for `arch`, else any validated one (for services
    /// such as language servers that work with either).
    pub fn config_or_any(&self, arch: &str) -> Option<ToolchainConfig> {
        let c = self.configs.read().unwrap();
        c.get(arch)
            .or_else(|| c.get("x64"))
            .or_else(|| c.values().next())
            .cloned()
    }

    /// Variables for processes that should use the validated toolchain.
    pub fn variables(&self, arch: &str) -> Option<Vec<(String, Option<String>)>> {
        self.config_or_any(arch)
            .map(|c| c.environment.variables(&c.extra_dirs()))
    }

    pub fn status_payload(&self, arch: &str) -> Value {
        let configs = self.configs.read().unwrap();
        let by_arch: serde_json::Map<String, Value> = ["x64", "x86"]
            .iter()
            .map(|a| {
                let c = configs.get(*a);
                (
                    (*a).to_string(),
                    json!({ "quick": store::quick_check(c), "config": c }),
                )
            })
            .collect();
        let c = configs.get(arch);
        json!({
            "arch": arch,
            "quick": store::quick_check(c),
            "config": c,
            "byArch": by_arch,
            "file": self.file,
        })
    }
}

/// Toolchain definitions contributed by plugins (`contributes.toolchains`).
pub fn definitions(state: &AppState) -> Vec<ToolchainDef> {
    let set = state.plugins.read().unwrap();
    let mut defs = Vec::new();
    for p in &set.plugins {
        if let Some(v) = p.manifest.contributes.other.get("toolchains")
            && let Ok(list) = serde_json::from_value::<Vec<ToolchainDef>>(v.clone())
        {
            defs.extend(list);
        }
    }
    defs
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn toolchains_status(state: State<'_, AppState>, tc: State<'_, Toolchains>) -> Value {
    tc.status_payload(&active_arch(&state))
}

/// Definitions (tools and probes) for the wizard's checklist.
#[tauri::command]
pub fn toolchains_definitions(state: State<'_, AppState>) -> Vec<ToolchainDef> {
    definitions(&state)
}

#[tauri::command]
pub async fn toolchains_detect(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    hints: Hints,
) -> Result<Vec<EnvReport>, String> {
    let defs = definitions(&state);
    let mut hints = hints;
    // The saved MSYS2 root (setting) is always a candidate.
    if let Some(root) = state
        .settings
        .lock()
        .unwrap()
        .get("toolchains.msys2Root")
        .and_then(|v| v.as_str().map(PathBuf::from))
        && !root.as_os_str().is_empty()
    {
        hints.msys2_roots.push(root);
    }
    let reports = detect::detect(&defs, &hints).await;
    *tc.reports.lock().unwrap() = reports.clone();
    Ok(reports)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateArgs {
    environment_id: String,
    #[serde(default)]
    skipped: Vec<String>,
    #[serde(default)]
    preferences: Option<Preferences>,
    #[serde(default)]
    hints: Hints,
}

/// Run every probe against the chosen environment, stream results, then save
/// `toolchains.json` (status `ready` only if everything passed).
#[tauri::command]
pub async fn toolchains_validate(
    app: AppHandle,
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: ValidateArgs,
) -> Result<Value, String> {
    let defs = definitions(&state);
    let env = tc
        .reports
        .lock()
        .unwrap()
        .iter()
        .find(|r| r.environment.id == args.environment_id)
        .map(|r| r.environment.clone())
        .ok_or_else(|| {
            format!(
                "unknown environment {} (run detection first)",
                args.environment_id
            )
        })?;
    // Re-inspect: tools may have been installed since detection.
    let report = detect::inspect(&env, &defs, &args.hints).await;
    let work = state.paths.home.join("probes");
    let _ = std::fs::remove_dir_all(&work);
    let emit_app = app.clone();
    let results = opcode_toolchain::validate(&defs, &report, &args.skipped, &work, |r| {
        let _ = emit_app.emit(EVT_PROBE, r);
    })
    .await;
    let cfg = store::build_config(
        &report,
        &results,
        &args.skipped,
        args.preferences.unwrap_or_default(),
        now_ms(),
    );
    {
        let mut configs = tc.configs.write().unwrap();
        configs.insert(cfg.environment.arch().to_string(), cfg.clone());
        store::save(&tc.file, &configs)
            .map_err(|e| format!("could not save {}: {e}", tc.file.display()))?;
    }
    if cfg.status == ConfigStatus::Ready
        && let Some(root) = cfg.environment.msys2_root()
    {
        // ${msys2Root} for language servers and other contributions.
        let _ = state
            .settings
            .lock()
            .unwrap()
            .set("toolchains.msys2Root", Some(json!(root)));
    }
    let _ = app.emit(EVT_STATUS, tc.status_payload(&active_arch(&state)));
    Ok(json!({ "report": report, "results": results, "config": cfg }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallArgs {
    components: Vec<String>,
    #[serde(default)]
    msys2_root: Option<String>,
    #[serde(default)]
    packages: Vec<String>,
    #[serde(default)]
    arch: Vec<String>,
    #[serde(default)]
    dry_run: bool,
    /// Full MSYS2 update first (tools that are too old).
    #[serde(default)]
    upgrade: bool,
}

/// `\\?\C:\x` → `C:\x` (and `\\?\UNC\s\x` → `\\s\x`). Tauri's resource dir is
/// verbatim, and Windows PowerShell 5.1 leaves `$PSScriptRoot` null for
/// scripts started from such a path.
fn without_verbatim_prefix(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

#[cfg(test)]
mod tests {
    use super::without_verbatim_prefix as strip;
    use std::path::PathBuf;

    #[test]
    fn strips_verbatim_prefixes() {
        assert_eq!(
            strip(PathBuf::from(r"\\?\F:\a\scripts")),
            PathBuf::from(r"F:\a\scripts")
        );
        assert_eq!(
            strip(PathBuf::from(r"\\?\UNC\srv\share\s")),
            PathBuf::from(r"\\srv\share\s")
        );
        assert_eq!(
            strip(PathBuf::from(r"C:\plain")),
            PathBuf::from(r"C:\plain")
        );
    }
}

/// Run `Install-Toolchains.ps1 -Json`; each stdout line is an event for the UI.
#[tauri::command]
pub async fn toolchains_install(
    app: AppHandle,
    tc: State<'_, Toolchains>,
    args: InstallArgs,
) -> Result<Value, String> {
    if tc.install_pid.lock().unwrap().is_some() {
        return Err("an installation is already running".into());
    }
    let script = tc.scripts.join("Install-Toolchains.ps1");
    if !script.is_file() {
        return Err(format!("installer script not found: {}", script.display()));
    }
    let only =
        |list: &[String], allowed: &[&str]| list.iter().all(|c| allowed.contains(&c.as_str()));
    if !only(
        &args.components,
        &["msys2", "gcc", "cmake", "nasm", "clangd", "vcpkg"],
    ) || !only(&args.arch, &["x64", "x86"])
    {
        return Err("invalid installer arguments".into());
    }
    if args.packages.iter().any(|p| {
        !p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.+".contains(c))
    }) {
        return Err("invalid package name".into());
    }
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ])
    .arg(&script)
    .arg("-Json")
    .args(["-Components", &args.components.join(",")]);
    if !args.arch.is_empty() {
        cmd.args(["-Arch", &args.arch.join(",")]);
    }
    if !args.packages.is_empty() {
        cmd.args(["-Packages", &args.packages.join(",")]);
    }
    if let Some(root) = args.msys2_root.as_deref().filter(|r| !r.is_empty()) {
        cmd.args(["-Msys2Root", root]);
    }
    if args.dry_run {
        cmd.arg("-DryRun");
    }
    if args.upgrade {
        cmd.arg("-Upgrade");
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start PowerShell: {e}"))?;
    *tc.install_pid.lock().unwrap() = child.id();
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let mut stderr = BufReader::new(child.stderr.take().expect("piped")).lines();
    let err_app = app.clone();
    let err_task = tokio::spawn(async move {
        let mut collected = Vec::new();
        while let Ok(Some(l)) = stderr.next_line().await {
            let _ = err_app.emit(EVT_INSTALL, json!({ "type": "log", "message": l }));
            collected.push(l);
        }
        collected
    });
    let mut done: Option<Value> = None;
    while let Ok(Some(line)) = lines.next_line().await {
        let event: Value = serde_json::from_str(&line)
            .unwrap_or_else(|_| json!({ "type": "log", "message": line }));
        if event["type"] == "done" {
            done = Some(event.clone());
        }
        let _ = app.emit(EVT_INSTALL, event);
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    *app.state::<Toolchains>().install_pid.lock().unwrap() = None;
    let stderr_lines = err_task.await.unwrap_or_default();
    let ok = status.success() && done.as_ref().is_some_and(|d| d["ok"] == true);
    Ok(json!({
        "ok": ok,
        "exitCode": status.code(),
        "done": done,
        "stderr": stderr_lines.into_iter().rev().take(20).collect::<Vec<_>>(),
    }))
}

/// Stop a running installation, including pacman and other child processes.
#[tauri::command]
pub fn toolchains_install_cancel(tc: State<'_, Toolchains>) -> bool {
    let Some(pid) = *tc.install_pid.lock().unwrap() else {
        return false;
    };
    let mut kill = std::process::Command::new("taskkill");
    kill.args(["/T", "/F", "/PID", &pid.to_string()]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        kill.creation_flags(0x0800_0000);
    }
    kill.status().is_ok_and(|s| s.success())
}
