//! IPC surface between the Rust core and the UI. Thin: logic lives in
//! `opcode-core`; this module only adapts it to Tauri.

use opcode_core::API_VERSION;
use opcode_core::commands::{CommandDescriptor, Dispatch, Owner};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::state::{AppState, REMOTE_COMMAND_TIMEOUT};

pub const EVT_COMMAND_INVOKE: &str = "command://invoke";
pub const EVT_SETTINGS_CHANGED: &str = "settings://changed";
pub const EVT_PLUGINS_CHANGED: &str = "plugins://changed";

pub fn plugins_payload(state: &AppState) -> Value {
    let set = state.plugins.read().unwrap();
    json!({ "plugins": set.plugins, "problems": set.problems })
}

pub fn settings_payload(state: &AppState) -> Value {
    let s = state.settings.lock().unwrap();
    json!({ "values": s.effective(), "schema": s.schema(), "diagnostics": s.diagnostics() })
}

/// Everything the UI needs to render its first frame, in one round trip.
#[tauri::command]
pub fn bootstrap(state: State<'_, AppState>, ws: State<'_, crate::workspace::Workspace>) -> Value {
    json!({
        "workspace": ws.root().map(|r| crate::workspace::workspace_info(&r)),
        "version": env!("CARGO_PKG_VERSION"),
        "apiVersion": API_VERSION,
        "bench": state.bench.is_some(),
        "paths": {
            "home": state.paths.home,
            "settingsFile": state.paths.settings_file,
            "userPlugins": state.paths.user_plugins,
            "bundledPlugins": state.bundled_plugins,
        },
        "settings": settings_payload(&state),
        "plugins": plugins_payload(&state),
        "commands": state.bus.list(),
    })
}

/// Called when the UI (re)starts: drop its previous dynamic registrations,
/// fail calls nobody will answer anymore, and stop sessions it owned
/// (language servers and terminals have per-UI protocol state).
#[tauri::command]
pub fn webview_reset(
    state: State<'_, AppState>,
    lsp: State<'_, crate::lsp::LspServers>,
    terms: State<'_, crate::terminal::Terminals>,
) {
    state.bus.reset_dynamic();
    state.fail_all_remote_calls("the UI reloaded");
    lsp.stop_all();
    terms.kill_all();
}

#[tauri::command]
pub fn commands_list(state: State<'_, AppState>) -> Vec<CommandDescriptor> {
    state.bus.list()
}

#[tauri::command]
pub fn commands_register(
    state: State<'_, AppState>,
    commands: Vec<CommandDescriptor>,
) -> Result<(), String> {
    let mut errors = Vec::new();
    for desc in commands {
        if let Owner::Plugin { plugin } = &desc.owner
            && state.plugins.read().unwrap().get(plugin).is_none()
        {
            errors.push(format!("{}: unknown plugin '{plugin}'", desc.id));
            continue;
        }
        if let Err(e) = state.bus.register_remote(desc, false) {
            errors.push(e.to_string());
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("\n"))
    }
}

#[tauri::command]
pub fn commands_unregister(state: State<'_, AppState>, ids: Vec<String>) {
    for id in ids {
        state.bus.unregister(&id);
    }
}

#[tauri::command]
pub async fn commands_execute(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    args: Option<Value>,
) -> Result<Value, String> {
    execute(&app, &state, &id, args.unwrap_or(Value::Null)).await
}

/// Execute any command on the bus. Shared by IPC and (later) the MCP server.
pub async fn execute(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    args: Value,
) -> Result<Value, String> {
    match state.bus.resolve(id, &args).map_err(|e| e.to_string())? {
        Dispatch::Core(handler) => handler(args).await,
        Dispatch::Remote(desc) => {
            let (call_id, rx) = state.begin_remote_call();
            let payload = json!({ "callId": call_id, "id": id, "args": args, "owner": desc.owner });
            if let Err(e) = app.emit(EVT_COMMAND_INVOKE, payload) {
                state.cancel_remote_call(call_id);
                return Err(format!("could not dispatch '{id}': {e}"));
            }
            match tokio::time::timeout(REMOTE_COMMAND_TIMEOUT, rx).await {
                Ok(Ok(result)) => result,
                Ok(Err(_)) => Err(format!("'{id}' was dropped without a result")),
                Err(_) => {
                    state.cancel_remote_call(call_id);
                    Err(format!(
                        "'{id}' timed out after {}s",
                        REMOTE_COMMAND_TIMEOUT.as_secs()
                    ))
                }
            }
        }
    }
}

#[tauri::command]
pub fn command_resolve(
    state: State<'_, AppState>,
    call_id: u64,
    ok: bool,
    value: Option<Value>,
    error: Option<String>,
) {
    let result = if ok {
        Ok(value.unwrap_or(Value::Null))
    } else {
        Err(error.unwrap_or_else(|| "failed".into()))
    };
    state.finish_remote_call(call_id, result);
}

#[tauri::command]
pub fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: Option<Value>,
) -> Result<Value, String> {
    let effective = state
        .settings
        .lock()
        .unwrap()
        .set(&key, value)
        .map_err(|e| e.to_string())?;
    if key == "window.material"
        && let Some(w) = app.get_webview_window("main")
    {
        crate::window::apply_material(&w, effective.as_str().unwrap_or("none"));
    }
    let _ = app.emit(
        EVT_SETTINGS_CHANGED,
        json!({ "changes": { key: effective.clone() } }),
    );
    Ok(effective)
}

#[tauri::command]
pub fn plugins_rescan(app: AppHandle, state: State<'_, AppState>) -> Value {
    rescan(&app, &state)
}

pub fn rescan(app: &AppHandle, state: &AppState) -> Value {
    state.load_plugins();
    let payload = json!({
        "plugins": plugins_payload(state),
        "settings": settings_payload(state),
        "commands": state.bus.list(),
    });
    let _ = app.emit(EVT_PLUGINS_CHANGED, payload.clone());
    payload
}

#[tauri::command]
pub fn window_set_theme_kind(window: WebviewWindow, kind: String) {
    crate::window::set_theme_kind(&window, &kind);
}

/// The UI has painted its first interactive frame.
#[tauri::command]
pub fn app_ready(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>) {
    if state.ready.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    crate::applog::log("UI ready: window shown");
    let _ = window.show();
    let _ = window.set_focus();
    if let Some(bench) = &state.bench {
        let elapsed = bench.started.elapsed().as_secs_f64() * 1000.0;
        let line = json!({ "mainToReadyMs": elapsed }).to_string();
        let _ = std::fs::write(&bench.out, line);
        app.exit(0);
    }
}
