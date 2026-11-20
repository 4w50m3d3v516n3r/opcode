#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ipc;
mod plugin_scheme;
mod state;
mod window;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use opcode_core::commands::{CommandDescriptor, Owner, sync_handler};
use opcode_core::paths::AppPaths;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::state::{AppState, Bench};

/// `--bench-startup <out.json>`: show the window, write timing once the UI
/// is interactive, exit. Used by `scripts/Measure-Startup.ps1`.
fn bench_arg(started: Instant) -> Option<Bench> {
    let mut args = std::env::args();
    while let Some(a) = args.next() {
        if a == "--bench-startup" {
            let out = args
                .next()
                .map(PathBuf::from)
                .unwrap_or_else(|| std::env::temp_dir().join("opcode-bench.json"));
            return Some(Bench { started, out });
        }
    }
    None
}

/// Bundled plugins: `OPCODE_BUNDLED_PLUGINS`, else the repo folder in debug
/// builds (so edits are live), else `<resources>/plugins`.
fn bundled_plugins_dir(app: &AppHandle) -> PathBuf {
    if let Some(p) = std::env::var_os("OPCODE_BUNDLED_PLUGINS") {
        return PathBuf::from(p);
    }
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    if cfg!(debug_assertions) && repo.is_dir() {
        return repo;
    }
    app.path()
        .resource_dir()
        .map(|d| d.join("plugins"))
        .ok()
        .filter(|d| d.is_dir())
        .unwrap_or(repo)
}

fn core_command(id: &str, title: &str, category: &str) -> CommandDescriptor {
    CommandDescriptor {
        id: id.into(),
        title: title.into(),
        category: Some(category.into()),
        description: None,
        args_schema: None,
        owner: Owner::Core,
    }
}

fn register_core_commands(app: &AppHandle, state: &AppState) {
    let bus = &state.bus;

    let handle = app.clone();
    bus.register_core(
        core_command("plugins.rescan", "Rescan Plugins", "Plugins"),
        sync_handler(move |_| Ok(ipc::rescan(&handle, &handle.state::<AppState>()))),
    )
    .expect("core command ids are unique");

    let home = state.paths.home.clone();
    bus.register_core(
        core_command(
            "app.openSettingsFolder",
            "Open Settings Folder",
            "Preferences",
        ),
        sync_handler(move |_| {
            std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
            std::process::Command::new("explorer")
                .arg(&home)
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }),
    )
    .expect("core command ids are unique");

    bus.register_core(
        core_command("app.version", "Version Info", "Help"),
        sync_handler(|_| {
            Ok(json!({
                "opcode": env!("CARGO_PKG_VERSION"),
                "pluginApi": opcode_core::API_VERSION,
                "tauri": tauri::VERSION,
            }))
        }),
    )
    .expect("core command ids are unique");

    let handle = app.clone();
    bus.register_core(
        core_command("app.quit", "Quit", "Application"),
        sync_handler(move |_| {
            handle.exit(0);
            Ok(Value::Null)
        }),
    )
    .expect("core command ids are unique");
}

fn main() {
    let started = Instant::now();
    let bench = bench_arg(started);

    tauri::Builder::default()
        .register_uri_scheme_protocol(plugin_scheme::SCHEME, plugin_scheme::handle)
        .setup(move |app| {
            let handle = app.handle().clone();
            let state = AppState::new(AppPaths::from_env(), bundled_plugins_dir(&handle), bench);
            register_core_commands(&handle, &state);

            let material = state
                .settings
                .lock()
                .unwrap()
                .get("window.material")
                .and_then(|v| v.as_str().map(String::from));
            if let Some(w) = app.get_webview_window("main") {
                window::apply_material(&w, material.as_deref().unwrap_or("none"));
            }
            app.manage(state);

            // Safety net: never leave the user with an invisible window if
            // the UI fails before it reports ready.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(4)).await;
                if let Some(w) = handle.get_webview_window("main")
                    && !w.is_visible().unwrap_or(true)
                {
                    let _ = w.show();
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ipc::bootstrap,
            ipc::webview_reset,
            ipc::commands_list,
            ipc::commands_register,
            ipc::commands_unregister,
            ipc::commands_execute,
            ipc::command_resolve,
            ipc::settings_set,
            ipc::plugins_rescan,
            ipc::window_set_theme_kind,
            ipc::app_ready,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Opcode");
}
