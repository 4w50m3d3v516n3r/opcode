//! Starts language servers contributed by plugins and relays JSON-RPC
//! between them and the UI's LSP client.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use opcode_lsp_host::{Event, LspProcess, ServerSpec, resolve_command};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::state::AppState;
use crate::workspace::Workspace;

pub const EVT_MESSAGE: &str = "lsp://message";
pub const EVT_STDERR: &str = "lsp://stderr";
pub const EVT_EXIT: &str = "lsp://exit";

/// Running servers by key, tagged with a spawn generation so a late exit
/// event of a killed server never removes its replacement.
#[derive(Default)]
pub struct LspServers {
    running: Mutex<HashMap<String, (u64, Arc<LspProcess>)>>,
    next_gen: std::sync::atomic::AtomicU64,
}

impl LspServers {
    /// Kill every server (the UI that owned their sessions is gone).
    pub fn stop_all(&self) {
        let all: Vec<_> = self
            .running
            .lock()
            .unwrap()
            .drain()
            .map(|(_, (_, p))| p)
            .collect();
        tauri::async_runtime::spawn(async move {
            for p in all {
                p.kill().await;
            }
        });
    }
}

fn expand(s: &str, vars: &[(&str, String)]) -> String {
    vars.iter().fold(s.to_string(), |acc, (k, v)| {
        acc.replace(&format!("${{{k}}}"), v)
    })
}

#[tauri::command]
pub async fn lsp_start(
    app: AppHandle,
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    servers: State<'_, LspServers>,
    toolchains: State<'_, crate::toolchains::Toolchains>,
    plugin: String,
    server: String,
) -> Result<Value, String> {
    let key = format!("{plugin}/{server}");
    if servers.running.lock().unwrap().contains_key(&key) {
        return Ok(json!({ "key": key, "alreadyRunning": true }));
    }
    let contrib = {
        let plugins = state.plugins.read().unwrap();
        let p = plugins
            .get(&plugin)
            .ok_or_else(|| format!("unknown plugin '{plugin}'"))?;
        p.manifest
            .contributes
            .language_servers
            .iter()
            .find(|s| s.id == server)
            .cloned()
            .ok_or_else(|| format!("plugin '{plugin}' has no language server '{server}'"))?
    };
    let (msys2_root, override_path) = {
        let s = state.settings.lock().unwrap();
        let root = s
            .get("toolchains.msys2Root")
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_default();
        let ov = contrib
            .path_setting
            .as_deref()
            .and_then(|k| s.get(k))
            .and_then(|v| v.as_str().map(String::from))
            .filter(|v| !v.trim().is_empty());
        (root, ov)
    };
    // The validated toolchain wins over the setting for ${msys2Root}.
    let tc_config = toolchains.config_or_any(&crate::toolchains::active_arch(&state));
    let msys2_root = tc_config
        .as_ref()
        .and_then(|c| c.environment.msys2_root().map(|r| r.display().to_string()))
        .unwrap_or(msys2_root);
    let root = ws.root();
    let vars = [
        ("msys2Root", msys2_root),
        ("userHome", std::env::var("USERPROFILE").unwrap_or_default()),
        (
            "workspaceFolder",
            root.as_ref()
                .map(|r| r.display().to_string())
                .unwrap_or_default(),
        ),
    ];
    let search: Vec<PathBuf> = contrib
        .search_paths
        .iter()
        .map(|p| PathBuf::from(expand(p, &vars)))
        .collect();
    let command = match &override_path {
        Some(p) => {
            resolve_command(p, &[]).ok_or_else(|| format!("{p} (from setting) does not exist"))?
        }
        None => resolve_command(&contrib.command, &search).ok_or_else(|| {
            let mut msg = format!(
                "{} was not found (searched {} and PATH).",
                contrib.command,
                search
                    .iter()
                    .map(|p| p.display().to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            if let Some(hint) = &contrib.install_hint {
                msg.push(' ');
                msg.push_str(hint);
            }
            msg
        })?,
    };
    let spec = ServerSpec {
        command: command.clone(),
        args: contrib.args.iter().map(|a| expand(a, &vars)).collect(),
        cwd: root,
        // Servers see the validated toolchain first (clangd --query-driver, asm-lsp).
        env: toolchains
            .variables(&crate::toolchains::active_arch(&state))
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(k, v)| v.map(|v| (k, v)))
            .collect(),
    };
    let generation = servers
        .next_gen
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ev_app = app.clone();
    let ev_key = key.clone();
    let proc = LspProcess::spawn(&spec, move |e| match e {
        Event::Message(msg) => {
            let _ = ev_app.emit(EVT_MESSAGE, json!({ "key": ev_key, "msg": msg }));
        }
        Event::Stderr(line) => {
            let _ = ev_app.emit(EVT_STDERR, json!({ "key": ev_key, "line": line }));
        }
        Event::Exited(code) => {
            let servers = ev_app.state::<LspServers>();
            let mut running = servers.running.lock().unwrap();
            // Only the current generation counts; a killed predecessor exits silently.
            if running.get(&ev_key).is_some_and(|(g, _)| *g == generation) {
                running.remove(&ev_key);
                drop(running);
                let _ = ev_app.emit(EVT_EXIT, json!({ "key": ev_key, "code": code }));
            }
        }
    })
    .map_err(|e| format!("could not start {}: {e}", command.display()))?;
    servers
        .running
        .lock()
        .unwrap()
        .insert(key.clone(), (generation, proc));
    Ok(json!({
        "key": key,
        "command": command,
        "initializationOptions": contrib.initialization_options,
    }))
}

#[tauri::command]
pub async fn lsp_send(
    servers: State<'_, LspServers>,
    key: String,
    msg: Value,
) -> Result<(), String> {
    let proc = servers
        .running
        .lock()
        .unwrap()
        .get(&key)
        .map(|(_, p)| p.clone())
        .ok_or_else(|| format!("{key} is not running"))?;
    proc.send(&msg).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lsp_stop(servers: State<'_, LspServers>, key: String) -> Result<(), String> {
    let proc = servers.running.lock().unwrap().remove(&key);
    if let Some((_, p)) = proc {
        p.kill().await;
    }
    Ok(())
}
