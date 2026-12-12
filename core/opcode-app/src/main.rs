#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod applog;
mod build;
mod claude;
mod debug;
mod format;
mod ipc;
mod lsp;
mod mcp;
mod packages;
mod plugin_admin;
mod plugin_scheme;
mod refactor;
mod state;
mod terminal;
mod toolchains;
mod updates;
mod window;
mod workspace;

/// Installer scripts: `OPCODE_SCRIPTS`, the repo folder in debug builds, else `<resources>/scripts`.
fn scripts_dir(app: &AppHandle) -> PathBuf {
    if let Some(p) = std::env::var_os("OPCODE_SCRIPTS") {
        return PathBuf::from(p);
    }
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
    if cfg!(debug_assertions) && repo.is_dir() {
        return repo;
    }
    app.path()
        .resource_dir()
        .map(|d| d.join("scripts"))
        .ok()
        .filter(|d| d.is_dir())
        .unwrap_or(repo)
}

/// First positional command-line argument: a folder (or a file's folder) to open.
fn initial_path() -> Option<PathBuf> {
    initial_path_from(std::env::args().skip(1))
}

fn initial_path_from(mut args: impl Iterator<Item = String>) -> Option<PathBuf> {
    while let Some(a) = args.next() {
        if a == "--bench-startup" {
            args.next();
            continue;
        }
        if a.starts_with("--") {
            continue;
        }
        let p = PathBuf::from(a);
        return if p.is_file() {
            p.parent().map(PathBuf::from)
        } else {
            Some(p)
        };
    }
    None
}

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

/// `opcode.exe --nasm-dwarf <object>...`: the build step that adds DWARF
/// line tables to NASM objects (ADR-010). Runs before any UI starts.
fn nasm_dwarf_cli() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some("--nasm-dwarf") {
        return None;
    }
    let mut code = 0;
    for obj in args {
        if let Err(e) = opcode_nasm_dwarf::convert_file(std::path::Path::new(&obj), None) {
            eprintln!("{obj}: error: {e}");
            code = 1;
        }
    }
    Some(code)
}

fn main() {
    if let Some(code) = nasm_dwarf_cli()
        .or_else(mcp::relay_cli)
        .or_else(plugin_admin::pack_cli)
    {
        std::process::exit(code);
    }
    let started = Instant::now();
    let bench = bench_arg(started);
    applog::install_panic_hook();
    applog::log(format!("start {}", env!("CARGO_PKG_VERSION")));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_uri_scheme_protocol(plugin_scheme::SCHEME, plugin_scheme::handle)
        .setup(move |app| {
            // The main window is declared in tauri.conf.json with create:
            // false and created here, so the E2E tests' WebView2 arguments
            // reach it (window::browser_args).
            let mut config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .ok_or("no main window in tauri.conf.json")?;
            config.additional_browser_args = window::browser_args();
            applog::log(format!(
                "main window, browser args: {:?}",
                config.additional_browser_args
            ));
            if let Err(e) = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.build()
            {
                applog::log(format!("main window failed: {e}"));
                return Err(e.into());
            }
            applog::log("main window created");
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
            // Open a folder: command-line argument first, else the last one.
            let ws = workspace::Workspace::default();
            let reopen = state
                .settings
                .lock()
                .unwrap()
                .get("workspace.lastFolder")
                .and_then(|v| v.as_str().map(PathBuf::from))
                .filter(|p| !p.as_os_str().is_empty() && p.is_dir());
            let initial = initial_path().or(if state.bench.is_some() { None } else { reopen });
            if let Some(p) = initial
                && let Err(e) = ws.open(&handle, &p)
            {
                eprintln!("could not open {}: {e}", p.display());
            }
            let toolchains = toolchains::Toolchains::load(
                state.paths.home.join("toolchains.json"),
                scripts_dir(&handle),
            );
            app.manage(state);
            app.manage(toolchains);
            app.manage(ws);
            app.manage(terminal::Terminals::default());
            app.manage(build::Build::default());
            app.manage(debug::Debugger::default());
            app.manage(lsp::LspServers::default());
            app.manage(packages::Packages::default());
            app.manage(claude::Claude::default());
            app.manage(mcp::Mcp::default());
            app.manage(updates::Updates::default());
            app.manage(refactor::Refactor::default());
            applog::log("setup done");

            // Safety net: never leave the user with an invisible window if
            // the UI fails before it reports ready.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(4)).await;
                if let Some(w) = handle.get_webview_window("main")
                    && !w.is_visible().unwrap_or(true)
                {
                    applog::log("UI not ready after 4 s: showing the window");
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
            workspace::workspace_open,
            workspace::fs_list,
            workspace::fs_read,
            workspace::fs_resolve,
            workspace::fs_write,
            workspace::fs_create,
            workspace::fs_rename,
            workspace::fs_delete,
            workspace::fs_reveal,
            workspace::fs_walk,
            workspace::search_start,
            workspace::search_cancel,
            terminal::terminal_spawn,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            toolchains::toolchains_status,
            toolchains::toolchains_definitions,
            toolchains::toolchains_detect,
            toolchains::toolchains_validate,
            toolchains::toolchains_install,
            toolchains::toolchains_install_cancel,
            build::build_info,
            build::build_run,
            build::build_cancel,
            build::build_run_spec,
            build::build_view,
            build::build_pe_info,
            build::templates_list,
            build::templates_missing_packages,
            build::templates_create,
            format::format_document,
            refactor::refactor_plan,
            refactor::refactor_select,
            refactor::refactor_check,
            refactor::refactor_rename,
            refactor::refactor_delete,
            refactor::refactor_extract_variable,
            refactor::refactor_extract_function,
            refactor::refactor_inline,
            refactor::refactor_move_definition,
            refactor::refactor_create_matching,
            refactor::refactor_move_to_file,
            refactor::refactor_move_to_namespace,
            refactor::refactor_describe_signature,
            refactor::refactor_change_signature,
            refactor::refactor_encapsulate_field,
            refactor::refactor_describe_class,
            refactor::refactor_class_plan,
            refactor::refactor_introduce_constant,
            refactor::refactor_convert_macro,
            refactor::refactor_make_file_local,
            refactor::refactor_opaque_struct,
            refactor::refactor_rename_file,
            refactor::refactor_git_uncommitted,
            refactor::refactor_git_checkpoint,
            refactor::refactor_stale,
            refactor::refactor_discard,
            refactor::refactor_apply,
            refactor::refactor_undo,
            refactor::refactor_redo,
            refactor::refactor_history,
            refactor::refactor_engine_status,
            refactor::refactor_engine_restart,
            debug::debug_start,
            debug::debug_request,
            debug::debug_stop,
            debug::debug_processes,
            packages::packages_search,
            packages::packages_info,
            packages::packages_catalog,
            packages::packages_plan,
            packages::packages_apply,
            packages::packages_restore,
            packages::packages_asm_search,
            packages::packages_asm_install,
            packages::packages_github_search,
            packages::packages_github_install,
            packages::packages_vcpkg_setup,
            packages::packages_target_usage,
            claude::claude_status,
            claude::claude_start,
            claude::claude_send,
            claude::claude_stop,
            mcp::mcp_reply,
            mcp::mcp_tools,
            plugin_admin::plugins_grants,
            plugin_admin::plugins_grant,
            plugin_admin::plugins_revoke,
            plugin_admin::plugin_storage_get,
            plugin_admin::plugin_storage_set,
            plugin_admin::plugin_process_run,
            plugin_admin::plugin_fetch,
            plugin_admin::plugins_install,
            plugin_admin::plugins_uninstall,
            plugin_admin::plugins_pack,
            plugin_admin::plugin_dev_scaffold,
            plugin_admin::plugin_dev_validate,
            plugin_admin::plugin_dev_files,
            plugin_admin::plugin_dev_keep,
            plugin_admin::plugin_dev_discard,
            updates::updates_check,
            updates::updates_download,
            updates::updates_install,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Opcode");
}

#[cfg(test)]
mod tests {
    use super::initial_path_from;
    use std::path::PathBuf;

    fn args(a: &[&str]) -> impl Iterator<Item = String> {
        a.iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn picks_the_first_positional_argument() {
        let dir = std::env::temp_dir();
        let d = dir.to_string_lossy().to_string();
        assert_eq!(
            initial_path_from(args(&["--bench-startup", "out.json", &d])),
            Some(dir.clone())
        );
        assert_eq!(initial_path_from(args(&["--some-flag", &d])), Some(dir));
        assert_eq!(
            initial_path_from(args(&["--bench-startup", "out.json"])),
            None
        );
    }

    #[test]
    fn a_file_argument_opens_its_folder() {
        let file = std::env::temp_dir().join(format!("opcode-arg-{}.asm", std::process::id()));
        std::fs::write(&file, "").unwrap();
        assert_eq!(
            initial_path_from(args(&[&file.to_string_lossy()])),
            file.parent().map(PathBuf::from)
        );
        let _ = std::fs::remove_file(file);
    }
}
