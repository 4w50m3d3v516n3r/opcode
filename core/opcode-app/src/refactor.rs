//! Refactoring IPC (ADR-015, ADR-017): plans from the UI's clangd edits,
//! the pre-apply parse check through `opcode-refactord`, apply, undo/redo.
//! The logic lives in `opcode-refactor`; this module supplies the window's
//! context (folder, toolchain, settings) and the engine process.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use opcode_refactor::compiledb;
use opcode_refactor::engine::{Engine, EngineConfig, EngineError};
use opcode_refactor::format::ClangFormat;
use opcode_refactor::guard::{DEFAULT_EXCLUDED, Guard, project_excluded};
use opcode_refactor::history::Summary;
use opcode_refactor::paths::key;
use opcode_refactor::plan::{Level, Note, RefactorPlan};
use opcode_refactor::session::{Applied, PlanRequest, Session};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::State;

use crate::state::AppState;
use crate::toolchains::{Toolchains, active_arch};
use crate::workspace::Workspace;

#[derive(Default)]
pub struct Refactor {
    session: Mutex<Session>,
    engine: OnceLock<Option<Arc<Engine>>>,
}

/// The text of an open editor buffer.
#[derive(Debug, Deserialize)]
pub struct Buffer {
    path: PathBuf,
    text: String,
}

fn buffer_map(buffers: Vec<Buffer>) -> BTreeMap<String, String> {
    buffers
        .into_iter()
        .map(|b| (key(&b.path), b.text))
        .collect()
}

/// `opcode-refactord.exe`: `OPCODE_REFACTORD`, next to the app
/// (`refactord\`), or the development build (`target\refactord\`).
fn engine_exe() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("OPCODE_REFACTORD") {
        return Some(PathBuf::from(p));
    }
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    [
        dir.join("refactord").join("opcode-refactord.exe"),
        dir.join("..")
            .join("refactord")
            .join("opcode-refactord.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

const GONE: &str = "the refactoring is no longer available; run it again";

fn setting(state: &AppState, k: &str) -> Option<Value> {
    state.settings.lock().unwrap().get(k)
}

/// Bring the session's guard, levels and formatter up to date with the
/// folder, toolchain and settings of the moment.
fn configure(s: &mut Session, state: &AppState, ws: &Workspace, tc: &Toolchains) -> Vec<Note> {
    let mut notes = vec![];
    let root = ws.root();
    let config = tc.config_or_any(&active_arch(state));
    let mut excluded: Vec<String> = setting(state, "refactor.excludedDirs")
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_else(|| DEFAULT_EXCLUDED.iter().map(|s| s.to_string()).collect());
    if let Some(r) = &root {
        match project_excluded(r) {
            Ok(more) => excluded.extend(more),
            Err(e) => notes.push(Note::new("config", e, None)),
        }
    }
    let mut protected: Vec<PathBuf> = vec![];
    if let Some(c) = &config {
        match c.environment.msys2_root() {
            Some(r) => protected.push(r.to_path_buf()),
            None => protected.extend(
                c.environment
                    .bin_dirs()
                    .iter()
                    .filter_map(|b| b.parent().map(Path::to_path_buf)),
            ),
        }
    }
    s.guard = Guard {
        root,
        protected,
        excluded,
    };
    s.levels = setting(state, "refactor.verification")
        .and_then(|v| serde_json::from_value::<HashMap<String, Level>>(v).ok())
        .unwrap_or_default();
    s.formatter = config
        .as_ref()
        .and_then(|c| {
            c.environment
                .bin_dirs()
                .into_iter()
                .map(|b| b.join("clang-format.exe"))
                .find(|p| p.is_file())
        })
        .map(|exe| Box::new(ClangFormat { exe }) as _);
    notes
}

fn session<'a>(r: &'a Refactor) -> std::sync::MutexGuard<'a, Session> {
    r.session.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub fn refactor_plan(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    request: PlanRequest,
    edit: Value,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let mut s = session(&r);
    let notes = configure(&mut s, &state, &ws, &tc);
    let mut request = request;
    request.warnings.extend(notes);
    s.plan_workspace_edit(request, &edit, &buffer_map(buffers))
}

#[tauri::command]
pub fn refactor_select(
    r: State<'_, Refactor>,
    id: u64,
    selected: Option<Vec<u32>>,
) -> Result<RefactorPlan, String> {
    session(&r).select(id, selected).ok_or_else(|| GONE.into())
}

#[tauri::command]
pub fn refactor_stale(r: State<'_, Refactor>, id: u64, buffers: Vec<Buffer>) -> Vec<PathBuf> {
    session(&r)
        .stale_files(id, &buffer_map(buffers))
        .unwrap_or_default()
}

#[tauri::command]
pub fn refactor_discard(r: State<'_, Refactor>, id: u64) {
    session(&r).discard(id);
}

#[tauri::command]
pub fn refactor_apply(
    r: State<'_, Refactor>,
    id: u64,
    buffers: Vec<Buffer>,
) -> Result<Applied, String> {
    session(&r)
        .apply(id, &buffer_map(buffers))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn refactor_undo(
    r: State<'_, Refactor>,
    buffers: Vec<Buffer>,
) -> Result<Option<Applied>, String> {
    session(&r)
        .undo(&buffer_map(buffers))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn refactor_redo(
    r: State<'_, Refactor>,
    buffers: Vec<Buffer>,
) -> Result<Option<Applied>, String> {
    session(&r)
        .redo(&buffer_map(buffers))
        .map_err(|e| e.to_string())
}

/// Undo/redo titles, and the paths the next undo or redo touches (so the UI
/// sends those buffers).
#[tauri::command]
pub fn refactor_history(r: State<'_, Refactor>) -> Value {
    let s = session(&r);
    let Summary {
        undo,
        redo,
        entries,
    } = s.history();
    json!({
        "undo": undo,
        "redo": redo,
        "entries": entries,
        "undoPaths": s.history.next_paths(false),
        "redoPaths": s.history.next_paths(true),
    })
}

fn engine<'a>(r: &'a Refactor, tc: &Toolchains, state: &AppState) -> Option<&'a Arc<Engine>> {
    r.engine
        .get_or_init(|| {
            let exe = engine_exe()?;
            let mut cfg = EngineConfig::new(exe);
            cfg.spec.env = tc
                .variables(&active_arch(state))
                .unwrap_or_default()
                .into_iter()
                .filter_map(|(k, v)| v.map(|v| (k, v)))
                .collect();
            Some(Arc::new(Engine::new(cfg)))
        })
        .as_ref()
}

#[tauri::command]
pub fn refactor_engine_status(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
) -> Value {
    match engine(&r, &tc, &state) {
        Some(e) => json!({ "installed": true, "status": e.status(), "stderr": e.stderr_tail() }),
        None => json!({ "installed": false }),
    }
}

#[tauri::command]
pub async fn refactor_engine_restart(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
) -> Result<(), String> {
    let e = engine(&r, &tc, &state)
        .ok_or("the refactoring engine is not installed")?
        .clone();
    e.restart().await;
    Ok(())
}

/// Errors (path, message) the engine reports for `file` with `overlays`.
async fn errors(
    e: &Engine,
    file: &Path,
    db: Option<&compiledb::CompileDb>,
    overlays: &[(PathBuf, String)],
) -> Result<Vec<(String, String, Value)>, EngineError> {
    let r = e
        .request(
            "document/check",
            json!({
                "file": file,
                "compileDatabase": db.map(|d| &d.path),
                "config": db.map(|d| &d.config),
                "overlays": overlays.iter().map(|(p, t)| json!({"path": p, "text": t})).collect::<Vec<_>>(),
            }),
        )
        .await?;
    Ok(r["diagnostics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| d["severity"] == "error")
        .map(|d| {
            (
                key(Path::new(d["path"].as_str().unwrap_or(""))),
                d["message"].as_str().unwrap_or("").to_string(),
                d.clone(),
            )
        })
        .collect())
}

/// The pre-apply parse check (ADR-018): parse every changed C/C++ file once
/// as it is and once as planned (overlays, nothing on disk changes); errors
/// only the planned text has make the plan `NeedsReview`.
#[tauri::command]
pub async fn refactor_check(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    id: u64,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let Some(plan) = session(&r).plan(id).cloned() else {
        return Err(GONE.into());
    };
    let Some(engine) = engine(&r, &tc, &state).cloned() else {
        let why = "the refactoring engine is not installed".to_string();
        return session(&r)
            .set_checked(id, Err(why))
            .ok_or_else(|| GONE.into());
    };
    let dbs = ws
        .root()
        .map(|root| compiledb::discover(&root))
        .unwrap_or_default();
    let preset = format!(
        "{}-{}",
        active_arch(&state),
        setting(&state, "build.configuration")
            .and_then(|v| v.as_str().map(str::to_lowercase))
            .unwrap_or_else(|| "debug".into())
    );
    let db = dbs.iter().find(|d| d.config == preset).or(dbs.first());

    let base: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let mut planned = base.clone();
    for f in &plan.files {
        if let Some(after) = &f.after {
            planned.retain(|(p, _)| key(p) != key(&f.path));
            planned.push((f.path.clone(), after.clone()));
        }
    }
    let cxx = |p: &Path| {
        matches!(
            p.extension()
                .and_then(|e| e.to_str())
                .map(str::to_lowercase)
                .as_deref(),
            Some("c" | "cc" | "cpp" | "cxx" | "h" | "hh" | "hpp" | "hxx" | "inl")
        )
    };
    let mut new_errors = vec![];
    for f in plan
        .files
        .iter()
        .filter(|f| f.after.is_some() && cxx(&f.path))
    {
        let (before, after) = match (
            errors(&engine, &f.path, db, &base).await,
            errors(&engine, &f.path, db, &planned).await,
        ) {
            (Ok(b), Ok(a)) => (b, a),
            (Err(e), _) | (_, Err(e)) => {
                return session(&r)
                    .set_checked(id, Err(e.to_string()))
                    .ok_or_else(|| GONE.into());
            }
        };
        let mut known: Vec<(String, String)> = before.into_iter().map(|(p, m, _)| (p, m)).collect();
        for (p, m, d) in after {
            if let Some(i) = known.iter().position(|k| k.0 == p && k.1 == m) {
                known.swap_remove(i);
                continue;
            }
            let at = format!(
                "{}:{}",
                d["path"].as_str().unwrap_or(""),
                d["line"].as_u64().unwrap_or(0)
            );
            new_errors.push(Note::new(
                "newError",
                format!("After this change: {m} ({at})"),
                Some(Path::new(d["path"].as_str().unwrap_or(""))),
            ));
        }
    }
    session(&r)
        .set_checked(id, Ok(new_errors))
        .ok_or_else(|| GONE.into())
}
