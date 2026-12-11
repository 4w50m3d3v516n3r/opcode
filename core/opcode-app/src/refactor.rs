//! Refactoring IPC (ADR-015, ADR-017): plans from the UI's clangd edits,
//! the pre-apply parse check through `opcode-refactord`, apply, undo/redo.
//! The logic lives in `opcode-refactor`; this module supplies the window's
//! context (folder, toolchain, settings) and the engine process.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use opcode_refactor::compiledb;
use opcode_refactor::engine::{Engine, EngineConfig, EngineError};
use opcode_refactor::filerename;
use opcode_refactor::format::ClangFormat;
use opcode_refactor::guard::{DEFAULT_EXCLUDED, Guard, project_excluded};
use opcode_refactor::history::Summary;
use opcode_refactor::paths::key;
use opcode_refactor::plan::{Buffers, Level, Note, RefactorPlan, Source};
use opcode_refactor::rename::{self as engine_rename, EngineRename, RenameRequest};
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
#[derive(Debug, Clone, Deserialize)]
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
        .map(|exe| Box::new(ClangFormat::project(exe)) as _);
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

/// Files the word search may add to a rename; above this, only clangd's
/// files are parsed (ADR-019).
const MAX_SEARCHED_FILES: usize = 300;

/// The answer when the engine is not installed: the UI renames with clangd.
const NO_ENGINE: &str = "no-engine";

const CXX_GLOBS: &str = "*.c,*.cc,*.cpp,*.cxx,*.c++,*.h,*.hh,*.hpp,*.hxx,*.h++,*.inl,*.ipp,*.tpp";

/// Files under `root` matching `include` (globs) that contain `text`, as a
/// whole word or anywhere.
fn files_mentioning(root: &Path, text: &str, whole_word: bool, include: &str) -> Vec<PathBuf> {
    let q = opcode_core::search::SearchQuery {
        pattern: text.to_string(),
        regex: false,
        case_sensitive: true,
        whole_word,
        include: include.into(),
        exclude: String::new(),
    };
    let found = Mutex::new(vec![]);
    let _ = opcode_core::search::search(
        root,
        &q,
        100_000,
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
        |m| found.lock().unwrap().push(m.path),
    );
    found.into_inner().unwrap_or_default()
}

/// An engine error as the UI sees it: an engine that cannot do the request
/// (not startable, disabled, another LLVM, an older engine without the
/// method) is `no-engine`.
fn engine_message(e: EngineError) -> String {
    match e {
        EngineError::Unavailable { .. } | EngineError::Disabled | EngineError::Version { .. } => {
            NO_ENGINE.to_string()
        }
        EngineError::Rpc {
            rpc_code: -32601, ..
        } => NO_ENGINE.to_string(),
        EngineError::Rpc { message, .. } => message,
        other => other.to_string(),
    }
}

/// Loads every compile database of the workspace into the engine; returns
/// them and the driver for files without one (the toolchain's g++).
async fn engine_context(
    engine: &Engine,
    root: Option<&Path>,
    tc: &Toolchains,
    state: &AppState,
) -> Result<(Vec<compiledb::CompileDb>, Option<PathBuf>), String> {
    let dbs = root.map(compiledb::discover).unwrap_or_default();
    if !dbs.is_empty() {
        engine
            .request(
                "compileDatabases/load",
                json!({"databases": dbs.iter().map(|d| json!({"config": d.config, "path": d.path})).collect::<Vec<_>>()}),
            )
            .await
            .map_err(engine_message)?;
    }
    let driver = tc.config_or_any(&active_arch(state)).and_then(|c| {
        c.environment
            .bin_dirs()
            .into_iter()
            .map(|b| b.join("g++.exe"))
            .find(|p| p.is_file())
    });
    Ok((dbs, driver))
}

/// Rename through the engine (ADR-019): clangd's files plus the word search
/// are parsed in every configuration, and the engine's plan comes back with
/// its macro, `#if` and clash checks. Fails with `no-engine` when the engine
/// is not installed.
#[tauri::command]
pub async fn refactor_rename(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    request: RenameRequest,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    symbol_plan(&state, &ws, &tc, &r, request, buffers, false).await
}

/// Safe delete: delete the symbol at the cursor (every declaration and its
/// definition) through the engine's `delete/plan`, which blocks while
/// anything uses it. Fails with `no-engine` when the engine is not installed.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_delete(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    files: Vec<PathBuf>,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let request = RenameRequest {
        file,
        position,
        new_name: String::new(),
        files,
        overloads: false,
        comments: false,
        strings: false,
    };
    symbol_plan(&state, &ws, &tc, &r, request, buffers, true).await
}

/// Extract the selection to a variable named `new_name` through the
/// engine's `extract/variable`. Fails with `no-engine` when the engine is not
/// installed, and with the reason when the selection cannot be extracted.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_extract_variable(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    range: opcode_refactor::text::Range,
    new_name: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    extract_plan(
        &state,
        &ws,
        &tc,
        &r,
        file,
        range,
        new_name,
        buffers,
        AstOp::ExtractVariable,
    )
    .await
}

/// Extract the selected statements to a function named `new_name` through
/// the engine's `extract/function`. Fails with `no-engine` when the engine
/// is not installed, and with the reason when they cannot be extracted.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_extract_function(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    range: opcode_refactor::text::Range,
    new_name: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let op = AstOp::ExtractFunction;
    extract_plan(&state, &ws, &tc, &r, file, range, new_name, buffers, op).await
}

/// Inline the local variable or type alias at `position`: every use (or,
/// for a variable without `all`, the use at the cursor) becomes its
/// initializer or the aliased type. Fails with the reason
/// when it cannot be inlined, and with "no-engine" without the engine.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_inline(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    all: bool,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let range = opcode_refactor::text::Range {
        start: position,
        end: position,
    };
    let op = AstOp::Inline { all };
    extract_plan(
        &state,
        &ws,
        &tc,
        &r,
        file,
        range,
        String::new(),
        buffers,
        op,
    )
    .await
}

const HEADER_EXTS: [&str; 5] = ["h", "hpp", "hh", "hxx", "inl"];
const SOURCE_EXTS: [&str; 4] = ["cpp", "cc", "cxx", "c"];

/// The matching source (`to_source`) or header of `file`: the same stem in
/// its folder, or in a sibling src/source/include/inc folder. A missing
/// source is created next to the header: `.c` when the folder has only C
/// sources. The bool says whether it exists.
fn counterpart(
    file: &Path,
    to_source: bool,
    exists: &dyn Fn(&Path) -> bool,
) -> Result<(PathBuf, bool), String> {
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let (from_exts, to_exts) = if to_source {
        (&HEADER_EXTS[..], &SOURCE_EXTS[..])
    } else {
        (&SOURCE_EXTS[..], &HEADER_EXTS[..])
    };
    if !from_exts.contains(&ext.as_str()) {
        return Err(if to_source {
            "Move to Source works on a function defined in a header.".into()
        } else {
            "Move to Header works on a function defined in a source file.".into()
        });
    }
    let (Some(dir), Some(stem)) = (file.parent(), file.file_stem()) else {
        return Err("the file has no folder".into());
    };
    let mut dirs = vec![dir.to_path_buf()];
    if let Some(up) = dir.parent() {
        for d in ["src", "source", "include", "inc"] {
            dirs.push(up.join(d));
        }
    }
    for d in &dirs {
        for e in to_exts {
            let p = d.join(stem).with_extension(e);
            if exists(&p) {
                return Ok((p, true));
            }
        }
    }
    if !to_source {
        return Err(format!(
            "There is no header {}.h next to the file to move the definition to.",
            stem.to_string_lossy()
        ));
    }
    let c_only = std::fs::read_dir(dir)
        .map(|rd| {
            let exts: Vec<String> = rd
                .filter_map(|e| e.ok())
                .filter_map(|e| {
                    e.path()
                        .extension()
                        .map(|x| x.to_string_lossy().to_ascii_lowercase())
                })
                .filter(|x| SOURCE_EXTS.contains(&x.as_str()))
                .collect();
            !exts.is_empty() && exts.iter().all(|x| x == "c")
        })
        .unwrap_or(false);
    Ok((
        dir.join(stem)
            .with_extension(if c_only { "c" } else { "cpp" }),
        false,
    ))
}

fn is_header(file: &Path) -> bool {
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    HEADER_EXTS.contains(&ext.as_str())
}

/// Where the matching source or header of `file` is created; an error when
/// it exists.
fn new_counterpart(file: &Path, exists: &dyn Fn(&Path) -> bool) -> Result<PathBuf, String> {
    let header = is_header(file);
    if !header && !filerename::is_cxx(file) {
        return Err("Create Matching Header/Source works on a C or C++ source or header.".into());
    }
    match counterpart(file, header, exists) {
        Ok((p, true)) => Err(format!(
            "{} exists already.",
            p.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        )),
        Ok((p, false)) => Ok(p),
        Err(_) => Ok(file.with_extension("h")), // a source without a header
    }
}

/// What [`matching_plan`] does.
enum Matching {
    /// Move the definition at the position to the source (true) or header.
    Move(opcode_refactor::text::Position, bool),
    /// Create the matching source or header.
    Create,
    /// Move the function or class at the position to another header.
    ToFile(opcode_refactor::text::Position, PathBuf),
    /// Move the function or class at the position (named so in the files to
    /// search) to a namespace.
    ToNamespace(opcode_refactor::text::Position, String, String),
}

/// Move a definition between a header and its source, create the matching
/// file, or move a symbol to another header; a new source is listed in the
/// CMake target next to a file of its folder.
async fn matching_plan(
    state: &AppState,
    ws: &Workspace,
    tc: &Toolchains,
    r: &Refactor,
    file: PathBuf,
    op: Matching,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let mut warnings = configure(&mut session(r), state, ws, tc);
    let Some(engine) = engine(r, tc, state).cloned() else {
        return Err(NO_ENGINE.into());
    };
    let overlays: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let map: BTreeMap<String, String> = overlays.iter().map(|(p, t)| (key(p), t.clone())).collect();
    let base = Buffers(&map);
    let exists_fn = |p: &Path| map.contains_key(&key(p)) || p.is_file();
    let target = match &op {
        Matching::Move(_, to_source) => counterpart(&file, *to_source, &exists_fn)?.0,
        Matching::Create => new_counterpart(&file, &exists_fn)?,
        Matching::ToFile(_, t) => t.clone(),
        Matching::ToNamespace(..) => file.clone(),
    };
    let header = if is_header(&file) {
        file.clone()
    } else {
        target.clone()
    };
    let name_of = |p: &Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let stem_of = |p: &Path| {
        p.file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };

    // Candidates: the files that include the header (by name); CMake lists
    // that name a file of the same stem.
    let (files, cmake_files) = match ws.root() {
        Some(root) => {
            // A namespace move searches the symbol's name, the others the
            // header's.
            let (n, whole) = match &op {
                Matching::ToNamespace(_, name, _) => (name.clone(), true),
                _ => (name_of(&header), false),
            };
            let stems = [stem_of(&file), stem_of(&target)];
            tokio::task::spawn_blocking(move || {
                let mut cmake = files_mentioning(&root, &stems[0], false, "CMakeLists.txt,*.cmake");
                for c in files_mentioning(&root, &stems[1], false, "CMakeLists.txt,*.cmake") {
                    if !cmake.contains(&c) {
                        cmake.push(c);
                    }
                }
                (files_mentioning(&root, &n, whole, CXX_GLOBS), cmake)
            })
            .await
            .unwrap_or_default()
        }
        None => (vec![], vec![]),
    };
    if files.len() > MAX_SEARCHED_FILES {
        warnings.push(Note::new(
            "partialSearch",
            format!(
                "{} files mention {}; only {MAX_SEARCHED_FILES} were checked.",
                files.len(),
                name_of(&header)
            ),
            None,
        ));
    }
    let position = match &op {
        Matching::Move(p, _) | Matching::ToFile(p, _) | Matching::ToNamespace(p, ..) => *p,
        Matching::Create => opcode_refactor::text::Position {
            line: 0,
            character: 0,
        },
    };
    let range = opcode_refactor::text::Range {
        start: position,
        end: position,
    };
    let (dbs, driver) = engine_context(&engine, ws.root().as_deref(), tc, state).await?;
    let mut params =
        engine_rename::extract_params(&file, range, "", &base, &overlays, &dbs, driver.as_deref())?;
    params["target"] = json!(target);
    params["files"] = json!(
        files
            .into_iter()
            .take(MAX_SEARCHED_FILES)
            .collect::<Vec<_>>()
    );
    let method = match &op {
        Matching::Move(_, to_source) => {
            params["to"] = json!(if *to_source { "source" } else { "header" });
            "move/definition"
        }
        Matching::Create => "files/createMatching",
        Matching::ToFile(..) => {
            if let Ok((origin, true)) = counterpart(&file, true, &exists_fn) {
                params["originSource"] = json!(origin);
            }
            if let Ok((source, _)) = counterpart(&target, true, &exists_fn) {
                params["targetSource"] = json!(source);
            }
            "move/file"
        }
        Matching::ToNamespace(_, _, ns) => {
            params["namespace"] = json!(ns);
            "move/namespace"
        }
    };
    let answer = engine
        .request(method, params)
        .await
        .map_err(engine_message)?;
    let mut answer: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;

    // A new source goes into the build next to a file of its folder.
    let created: Vec<PathBuf> = answer
        .creates
        .iter()
        .filter(|c| !is_header(c))
        .cloned()
        .collect();
    for new in created {
        let mut siblings = vec![file.clone(), target.clone()];
        if let Some(dir) = new.parent()
            && let Ok(rd) = std::fs::read_dir(dir)
        {
            siblings.extend(
                rd.filter_map(|e| e.ok())
                    .map(|e| e.path())
                    .filter(|p| filerename::is_cxx(p)),
            );
        }
        let added: Vec<_> = cmake_files
            .iter()
            .filter_map(|c| {
                let (text, _) = opcode_refactor::plan::BaseReader::read(&base, c);
                filerename::cmake_add_source(c, &text?, &new, &siblings)
            })
            .collect();
        if added.is_empty() {
            warnings.push(Note::new(
                "notInBuild",
                format!(
                    "{} is new and no CMake list names a file next to it; add it to your build.",
                    name_of(&new)
                ),
                None,
            ));
        }
        answer.edits.extend(added);
    }
    let c = engine_rename::convert(&answer, &base)?;
    warnings.extend(c.warnings);
    let (kind, title) = match &op {
        Matching::Move(..) | Matching::ToFile(..) => (
            "move",
            format!("Move '{}' to {}", answer.symbol.name, name_of(&target)),
        ),
        Matching::Create => ("create", format!("Create {}", name_of(&target))),
        Matching::ToNamespace(_, _, ns) => (
            "move",
            format!("Move '{}' to namespace {ns}", answer.symbol.name),
        ),
    };
    let mut s = session(r);
    let plan = s.plan_workspace_edit(
        PlanRequest {
            kind: kind.into(),
            title,
            source: Source::Engine,
            params: json!({"target": target, "parsed": answer.parses.len()}),
            steps: vec![],
            atomic: true,
            warnings,
            blockers: c.blockers,
        },
        &c.edit,
        &map,
    )?;
    s.mark(plan.id, &c.marks);
    let checked = if c.parsed {
        Ok(c.new_errors)
    } else {
        Err("a translation unit did not parse".to_string())
    };
    s.set_checked(plan.id, checked).ok_or_else(|| GONE.into())
}

/// Move the function or class declared at `position` (named `name`) to
/// the namespace `namespace`: its declarations are wrapped, its uses
/// qualified.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_move_to_namespace(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    namespace: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let op = Matching::ToNamespace(position, name, namespace);
    matching_plan(&state, &ws, &tc, &r, file, op, buffers).await
}

/// `method` (signature/*, field/encapsulate or class/*, ADR-023 and ADR-024)
/// for the declaration at `position`; the files that mention any of `names`
/// are the candidates; `extra` parameters are added.
#[allow(clippy::too_many_arguments)]
async fn signature_request(
    state: &AppState,
    ws: &Workspace,
    tc: &Toolchains,
    r: &Refactor,
    file: &Path,
    position: opcode_refactor::text::Position,
    names: &[String],
    request: (&str, Option<serde_json::Value>),
    buffers: Vec<Buffer>,
) -> Result<(serde_json::Value, Vec<Note>, BTreeMap<String, String>), String> {
    let (method, extra) = request;
    let mut warnings = configure(&mut session(r), state, ws, tc);
    let Some(engine) = engine(r, tc, state).cloned() else {
        return Err(NO_ENGINE.into());
    };
    let overlays: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let map: BTreeMap<String, String> = overlays.iter().map(|(p, t)| (key(p), t.clone())).collect();
    let base = Buffers(&map);
    let files = match ws.root() {
        Some(root) => {
            let names = names.to_vec();
            tokio::task::spawn_blocking(move || {
                let mut all: Vec<PathBuf> = vec![];
                for n in &names {
                    for f in files_mentioning(&root, n, true, CXX_GLOBS) {
                        if !all.contains(&f) {
                            all.push(f);
                        }
                    }
                }
                all
            })
            .await
            .unwrap_or_default()
        }
        None => vec![],
    };
    if files.len() > MAX_SEARCHED_FILES {
        warnings.push(Note::new(
            "partialSearch",
            format!(
                "{} files mention {}; only {MAX_SEARCHED_FILES} were checked.",
                files.len(),
                names.join(", ")
            ),
            None,
        ));
    }
    let range = opcode_refactor::text::Range {
        start: position,
        end: position,
    };
    let (dbs, driver) = engine_context(&engine, ws.root().as_deref(), tc, state).await?;
    let mut params =
        engine_rename::extract_params(file, range, "", &base, &overlays, &dbs, driver.as_deref())?;
    params["files"] = json!(
        files
            .into_iter()
            .take(MAX_SEARCHED_FILES)
            .collect::<Vec<_>>()
    );
    match extra {
        Some(serde_json::Value::Object(extra)) => {
            for (k, v) in extra {
                params[k] = v;
            }
        }
        Some(_) => return Err("the request must be an object".into()),
        None => {}
    }
    let answer = engine
        .request(method, params)
        .await
        .map_err(engine_message)?;
    Ok((answer, warnings, map))
}

/// The signature of the function at `position` (ADR-023), to fill the
/// Change Signature dialog.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_describe_signature(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    buffers: Vec<Buffer>,
) -> Result<serde_json::Value, String> {
    let (answer, ..) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        ("signature/describe", None),
        buffers,
    )
    .await?;
    Ok(answer)
}

/// Change the signature of the function at `position` (ADR-023): every
/// declaration, definition, override and call. Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_change_signature(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    signature: serde_json::Value,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        ("signature/plan", Some(signature.clone())),
        buffers,
    )
    .await?;
    let name = answer["symbol"]["name"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let title = match signature["parameterObject"]["type"].as_str() {
        Some(t) => format!("Introduce parameter object '{t}' for '{}'", name),
        None if signature["static"] == true => {
            format!("Make '{}' static", name)
        }
        None if signature["toFree"] == true => {
            format!("Convert '{}' to a free function", name)
        }
        None if signature["constPointers"] == true => {
            format!("Add const to the pointer parameters of '{}'", name)
        }
        None if signature["toMember"] == true => {
            format!("Convert '{}' to a member function", name)
        }
        None => format!("Change the signature of '{}'", name),
    };
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("signature", title),
        json!({ "signature": signature }),
    )
}

/// The plan of an engine answer shaped like rename's: atomic, checked.
fn engine_plan(
    r: &Refactor,
    answer: serde_json::Value,
    mut warnings: Vec<Note>,
    map: &BTreeMap<String, String>,
    (kind, title): (&str, String),
    mut params: serde_json::Value,
) -> Result<RefactorPlan, String> {
    let answer: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let base = Buffers(map);
    let c = engine_rename::convert(&answer, &base)?;
    warnings.extend(c.warnings);
    params["parsed"] = json!(answer.parses.len());
    let mut s = session(r);
    let plan = s.plan_workspace_edit(
        PlanRequest {
            kind: kind.into(),
            title,
            source: Source::Engine,
            params,
            steps: vec![],
            atomic: true,
            warnings,
            blockers: c.blockers,
        },
        &c.edit,
        map,
    )?;
    s.mark(plan.id, &c.marks);
    let checked = if c.parsed {
        Ok(c.new_errors)
    } else {
        Err("a translation unit did not parse".to_string())
    };
    s.set_checked(plan.id, checked).ok_or_else(|| GONE.into())
}

/// Encapsulate the data member at `position`, named `name` (ADR-024): a
/// getter, a setter unless `setter` is empty, the field renamed to `field`;
/// every use outside the class goes through them. Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_encapsulate_field(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    getter: String,
    setter: String,
    field: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let request = json!({"getter": getter, "setter": setter, "field": field});
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        ("field/encapsulate", Some(request.clone())),
        buffers,
    )
    .await?;
    let title = format!("Encapsulate field '{name}'");
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("encapsulateField", title),
        json!({ "field": request }),
    )
}

/// Replace the literal at `position` with the constant `name` (ADR-025):
/// `form` (constexpr, static const, define, enum) and `scope` (this,
/// function, file). Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_introduce_constant(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    form: String,
    scope: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let request = json!({"name": name, "form": form, "scope": scope});
    // Only the file changes: no other candidate to search for.
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        &[],
        ("constant/introduce", Some(request.clone())),
        buffers,
    )
    .await?;
    let title = answer["symbol"]["title"]
        .as_str()
        .unwrap_or("Introduce constant")
        .to_string();
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("constant", title),
        json!({ "constant": request }),
    )
}

/// Convert the macro `name` at `position` (its #define or a use, ADR-025)
/// to a constant of `form` or, `to` "function", to an inline function; the
/// files that mention it are the candidates. Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_convert_macro(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    to: String,
    form: Option<String>,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let method = match to.as_str() {
        "constant" => "macro/toConstant",
        "function" => "macro/toFunction",
        _ => return Err(format!("unknown conversion '{to}'")),
    };
    let request = json!({ "form": form.unwrap_or_default() });
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        (method, Some(request.clone())),
        buffers,
    )
    .await?;
    let title = answer["symbol"]["title"]
        .as_str()
        .unwrap_or("Convert a macro")
        .to_string();
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("macro", title),
        json!({ "macro": name, "to": to, "request": request }),
    )
}

/// Make the definitions of the source `file` that no other file uses
/// `static` (ADR-025): the engine names them, the files that mention any of
/// them are the candidates. Always a preview.
#[tauri::command]
pub async fn refactor_make_file_local(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let start = opcode_refactor::text::Position {
        line: 0,
        character: 0,
    };
    let (described, _, _) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        start,
        &[],
        ("linkage/describe", None),
        buffers.clone(),
    )
    .await?;
    let names: Vec<String> = described["symbols"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|s| s["name"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if names.is_empty() {
        return Err("Nothing in this file has external linkage that it could lose.".into());
    }
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        start,
        &names,
        ("linkage/plan", Some(json!({ "names": names }))),
        buffers,
    )
    .await?;
    let title = answer["symbol"]["title"]
        .as_str()
        .unwrap_or("Make definitions file-local")
        .to_string();
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("linkage", title),
        json!({ "names": names }),
    )
}

/// Move the struct `name` at `position` in a header to its source and leave
/// an opaque declaration (ADR-025); `create` adds create and destroy
/// functions. Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_opaque_struct(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    create: bool,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let request = json!({ "create": create });
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        ("struct/opaque", Some(request.clone())),
        buffers,
    )
    .await?;
    let title = answer["symbol"]["title"]
        .as_str()
        .unwrap_or("Make a struct opaque")
        .to_string();
    engine_plan(&r, answer, warnings, &map, ("struct", title), request)
}

/// The class at `position`, named `name`, and its members (ADR-024): what
/// the class refactorings' dialog offers.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_describe_class(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    name: String,
    buffers: Vec<Buffer>,
) -> Result<serde_json::Value, String> {
    let (answer, _, _) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        std::slice::from_ref(&name),
        ("class/describe", None),
        buffers,
    )
    .await?;
    Ok(answer)
}

/// A class refactoring (ADR-024) of the class at `position`: `spec` is
/// class/plan's `{mode, members, name, base, field}`. The files that mention
/// any of `search` (the class and the members that move) are the
/// candidates. Always a preview.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_class_plan(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    search: Vec<String>,
    spec: serde_json::Value,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    if search.is_empty() {
        return Err("name the class".into());
    }
    let (answer, warnings, map) = signature_request(
        &state,
        &ws,
        &tc,
        &r,
        &file,
        position,
        &search,
        ("class/plan", Some(spec.clone())),
        buffers,
    )
    .await?;
    let title = answer["symbol"]["title"]
        .as_str()
        .unwrap_or("Change a class")
        .to_string();
    engine_plan(
        &r,
        answer,
        warnings,
        &map,
        ("class", title),
        json!({ "class": spec }),
    )
}

/// Move the function or class at `position` in a header to the header
/// `target` (created when missing); its definitions follow to the target's
/// source, and its users include the target.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_move_to_file(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    target: PathBuf,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let op = Matching::ToFile(position, target);
    matching_plan(&state, &ws, &tc, &r, file, op, buffers).await
}

/// Move the function definition at `position` to the matching source
/// (`to: "source"`) or header (`"header"`), creating a missing source.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri passes state as arguments.
pub async fn refactor_move_definition(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    position: opcode_refactor::text::Position,
    to: String,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    let op = Matching::Move(position, to == "source");
    matching_plan(&state, &ws, &tc, &r, file, op, buffers).await
}

/// Create the matching source of a header (its inline functions move
/// there) or the matching header of a source (declaring its functions).
#[tauri::command]
pub async fn refactor_create_matching(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    file: PathBuf,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    matching_plan(&state, &ws, &tc, &r, file, Matching::Create, buffers).await
}

/// What [`extract_plan`] asks the engine for.
#[derive(Clone, Copy)]
enum AstOp {
    ExtractVariable,
    ExtractFunction,
    Inline { all: bool },
}

#[allow(clippy::too_many_arguments)]
async fn extract_plan(
    state: &AppState,
    ws: &Workspace,
    tc: &Toolchains,
    r: &Refactor,
    file: PathBuf,
    range: opcode_refactor::text::Range,
    new_name: String,
    buffers: Vec<Buffer>,
    op: AstOp,
) -> Result<RefactorPlan, String> {
    let mut warnings = configure(&mut session(r), state, ws, tc);
    let Some(engine) = engine(r, tc, state).cloned() else {
        return Err(NO_ENGINE.into());
    };
    let overlays: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let map: BTreeMap<String, String> = overlays.iter().map(|(p, t)| (key(p), t.clone())).collect();
    let base = Buffers(&map);
    let (dbs, driver) = engine_context(&engine, ws.root().as_deref(), tc, state).await?;
    let mut params = engine_rename::extract_params(
        &file,
        range,
        &new_name,
        &base,
        &overlays,
        &dbs,
        driver.as_deref(),
    )?;
    let (method, kind, title) = match op {
        AstOp::ExtractFunction => ("extract/function", "extractFunction", "Extract function"),
        AstOp::ExtractVariable => ("extract/variable", "extractVariable", "Extract variable"),
        AstOp::Inline { all } => {
            params["all"] = json!(all);
            // A type alias is inlined in every file that mentions it.
            let name = engine_rename::name_at(&base, &file, range.start);
            if let (Some(root), Some(name)) = (ws.root(), name) {
                let label = name.clone();
                let found = tokio::task::spawn_blocking(move || {
                    files_mentioning(&root, &name, true, CXX_GLOBS)
                })
                .await
                .unwrap_or_default();
                if found.len() <= MAX_SEARCHED_FILES {
                    params["files"] = json!(found);
                } else {
                    warnings.push(Note::new(
                        "partialSearch",
                        format!(
                            "{} files mention '{label}'; only the current file was parsed, so uses in others may be missed.",
                            found.len()
                        ),
                        None,
                    ));
                }
            }
            ("inline/plan", "inline", "Inline")
        }
    };
    let answer = engine
        .request(method, params)
        .await
        .map_err(engine_message)?;
    let answer: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let c = engine_rename::convert(&answer, &base)?;
    warnings.extend(c.warnings);
    let mut s = session(r);
    let plan = s.plan_workspace_edit(
        PlanRequest {
            kind: kind.into(),
            title: format!("{title} '{}'", answer.symbol.name),
            source: Source::Engine,
            params: json!({"newName": answer.symbol.name, "parsed": answer.parses.len()}),
            steps: vec![],
            atomic: true,
            warnings,
            blockers: c.blockers,
        },
        &c.edit,
        &map,
    )?;
    s.mark(plan.id, &c.marks);
    let checked = if c.parsed {
        Ok(c.new_errors)
    } else {
        Err("the file did not parse".to_string())
    };
    s.set_checked(plan.id, checked).ok_or_else(|| GONE.into())
}

/// An engine plan over the symbol at the cursor: rename, or (with `delete`)
/// safe delete. The candidate files are those that mention its name.
async fn symbol_plan(
    state: &AppState,
    ws: &Workspace,
    tc: &Toolchains,
    r: &Refactor,
    request: RenameRequest,
    buffers: Vec<Buffer>,
    delete: bool,
) -> Result<RefactorPlan, String> {
    let mut warnings = configure(&mut session(r), state, ws, tc);
    let Some(engine) = engine(r, tc, state).cloned() else {
        return Err(NO_ENGINE.into());
    };
    let overlays: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let map: BTreeMap<String, String> = overlays.iter().map(|(p, t)| (key(p), t.clone())).collect();
    let base = Buffers(&map);
    let old = engine_rename::name_at(&base, &request.file, request.position).ok_or(if delete {
        "Place the cursor on a name to delete it."
    } else {
        "Place the cursor on a name to rename it."
    })?;

    let mut request = request;
    let root = ws.root();
    if let Some(root) = root.clone() {
        let name = old.clone();
        let found =
            tokio::task::spawn_blocking(move || files_mentioning(&root, &name, true, CXX_GLOBS))
                .await
                .unwrap_or_default();
        if found.len() <= MAX_SEARCHED_FILES {
            request.files.extend(found);
        } else {
            warnings.push(Note::new(
                "partialSearch",
                format!(
                    "{} files mention '{old}'; only the files clangd's index lists were parsed, so uses in others may be missed.",
                    found.len()
                ),
                None,
            ));
        }
    }
    let (dbs, driver) = engine_context(&engine, ws.root().as_deref(), tc, state).await?;
    let params = engine_rename::engine_params(&request, &base, &overlays, &dbs, driver.as_deref())?;
    let answer = engine
        .request(if delete { "delete/plan" } else { "rename/plan" }, params)
        .await
        .map_err(engine_message)?;
    let answer: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let c = engine_rename::convert(&answer, &base)?;
    warnings.extend(c.warnings);
    let mut s = session(r);
    let plan = s.plan_workspace_edit(
        PlanRequest {
            kind: if delete { "delete" } else { "rename" }.into(),
            title: if delete {
                format!("Delete '{}'", answer.symbol.name)
            } else {
                format!(
                    "Rename '{}' to '{}'",
                    answer.symbol.name, answer.symbol.new_name
                )
            },
            source: Source::Engine,
            params: json!({
                "oldName": answer.symbol.name,
                "newName": answer.symbol.new_name,
                "symbolKind": answer.symbol.kind,
                "parsed": answer.parses.len(),
            }),
            steps: vec![],
            atomic: true,
            warnings,
            blockers: c.blockers,
        },
        &c.edit,
        &map,
    )?;
    s.mark(plan.id, &c.marks);
    let checked = if c.parsed {
        Ok(c.new_errors)
    } else {
        Err("a translation unit did not parse".to_string())
    };
    s.set_checked(plan.id, checked).ok_or_else(|| GONE.into())
}

/// Rename or move a C/C++ file and fix every `#include` of it (and the CMake
/// lists that name it) through the engine's `includes/rename`. The plan's
/// first operation renames the file. Fails with `no-engine` when the engine
/// is not installed.
#[tauri::command]
pub async fn refactor_rename_file(
    state: State<'_, AppState>,
    ws: State<'_, Workspace>,
    tc: State<'_, Toolchains>,
    r: State<'_, Refactor>,
    from: PathBuf,
    to: PathBuf,
    buffers: Vec<Buffer>,
) -> Result<RefactorPlan, String> {
    filerename::validate(&from, &to, |p| p.exists())?;
    let mut warnings = configure(&mut session(&r), &state, &ws, &tc);
    let Some(engine) = engine(&r, &tc, &state).cloned() else {
        return Err(NO_ENGINE.into());
    };
    let overlays: Vec<(PathBuf, String)> = buffers.into_iter().map(|b| (b.path, b.text)).collect();
    let map: BTreeMap<String, String> = overlays.iter().map(|(p, t)| (key(p), t.clone())).collect();
    let base = Buffers(&map);
    let root = ws.root();
    let name = from
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();

    // Candidates: the C/C++ files and CMake lists that mention the name.
    let (files, cmake_files) = match root.clone() {
        Some(root) => {
            let n = name.clone();
            tokio::task::spawn_blocking(move || {
                (
                    files_mentioning(&root, &n, false, CXX_GLOBS),
                    files_mentioning(&root, &n, false, "CMakeLists.txt,*.cmake"),
                )
            })
            .await
            .unwrap_or_default()
        }
        None => (vec![], vec![]),
    };
    let files = if files.len() > MAX_SEARCHED_FILES {
        warnings.push(Note::new(
            "partialSearch",
            format!(
                "{} files mention {name}; only {MAX_SEARCHED_FILES} were checked, so includes in others may be missed.",
                files.len()
            ),
            None,
        ));
        files.into_iter().take(MAX_SEARCHED_FILES).collect()
    } else {
        files
    };
    let mut cmake = vec![];
    for c in &cmake_files {
        if let (Some(text), _) = opcode_refactor::plan::BaseReader::read(&base, c) {
            cmake.extend(filerename::cmake_edits(c, &text, &from, &to));
        }
    }

    let (dbs, driver) = engine_context(&engine, root.as_deref(), &tc, &state).await?;
    let params = filerename::engine_params(&from, &to, &files, &overlays, &dbs, driver.as_deref());
    let answer = engine
        .request("includes/rename", params)
        .await
        .map_err(engine_message)?;
    let answer: filerename::EngineIncludes =
        serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let c = filerename::convert_file_rename(answer, cmake, &from, &to, &base)?;
    warnings.extend(c.warnings);
    let shown = |p: &Path| {
        root.as_deref()
            .and_then(|r| p.strip_prefix(r).ok())
            .unwrap_or(p)
            .display()
            .to_string()
    };
    let title = if from.parent() == to.parent() {
        format!(
            "Rename {} to {}",
            shown(&from),
            to.file_name()
                .map(|n| n.to_string_lossy())
                .unwrap_or_default()
        )
    } else {
        format!("Move {} to {}", shown(&from), shown(&to))
    };
    let mut s = session(&r);
    let plan = s.plan_workspace_edit(
        PlanRequest {
            kind: "renameFile".into(),
            title,
            source: Source::Engine,
            params: json!({ "from": from, "to": to }),
            steps: vec![],
            atomic: true,
            warnings,
            blockers: c.blockers,
        },
        &c.edit,
        &map,
    )?;
    s.mark(plan.id, &c.marks);
    s.plan(plan.id).cloned().ok_or_else(|| GONE.into())
}

/// Uncommitted files in the workspace's git work tree; None without git or
/// outside a work tree (the checkpoint offer, ADR-018).
#[tauri::command]
pub async fn refactor_git_uncommitted(ws: State<'_, Workspace>) -> Result<Option<usize>, String> {
    let Some(root) = ws.root() else {
        return Ok(None);
    };
    Ok(
        tokio::task::spawn_blocking(move || opcode_refactor::checkpoint::uncommitted(&root))
            .await
            .unwrap_or(None),
    )
}

/// Keep the uncommitted changes as a stash entry or a WIP commit.
#[tauri::command]
pub async fn refactor_git_checkpoint(
    ws: State<'_, Workspace>,
    kind: opcode_refactor::checkpoint::Kind,
    message: String,
) -> Result<String, String> {
    let root = ws.root().ok_or("No folder is open.")?;
    tokio::task::spawn_blocking(move || opcode_refactor::checkpoint::create(&root, kind, &message))
        .await
        .map_err(|e| e.to_string())?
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
        // A renamed file is compared with itself under its old name.
        let old = f.renamed_from.as_deref().unwrap_or(&f.path);
        let (before, after) = match (
            errors(&engine, old, db, &base).await,
            errors(&engine, &f.path, db, &planned).await,
        ) {
            (Ok(mut b), Ok(a)) => {
                let (old_key, new_key) = (key(old), key(&f.path));
                for e in &mut b {
                    if e.0 == old_key {
                        e.0 = new_key.clone();
                    }
                }
                (b, a)
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_counterpart_is_found_next_to_the_file_or_in_a_sibling_folder() {
        let files = [
            r"C:\p\src\shape.cpp",
            r"C:\p\include\util.h",
            r"C:\p\src\util.cpp",
        ];
        let exists = |p: &Path| files.iter().any(|f| key(Path::new(f)) == key(p));
        let next = counterpart(Path::new(r"C:\p\src\shape.h"), true, &exists).unwrap();
        assert_eq!(key(&next.0), key(Path::new(r"C:\p\src\shape.cpp")));
        assert!(next.1);
        let sibling = counterpart(Path::new(r"C:\p\include\util.h"), true, &exists).unwrap();
        assert_eq!(key(&sibling.0), key(Path::new(r"C:\p\src\util.cpp")));
        let back = counterpart(Path::new(r"C:\p\src\util.cpp"), false, &exists).unwrap();
        assert_eq!(key(&back.0), key(Path::new(r"C:\p\include\util.h")));
        // A missing source is new; a missing header is an error; the
        // direction must fit the file.
        let new = counterpart(Path::new(r"C:\p\src\box.h"), true, &exists).unwrap();
        assert_eq!(key(&new.0), key(Path::new(r"C:\p\src\box.cpp")));
        assert!(!new.1);
        assert!(counterpart(Path::new(r"C:\p\src\shape.cpp"), false, &exists).is_err());
        assert!(counterpart(Path::new(r"C:\p\src\shape.cpp"), true, &exists).is_err());
        // Creating: the missing one, or an error when it exists.
        let header = new_counterpart(Path::new(r"C:\p\src\shape.cpp"), &exists).unwrap();
        assert_eq!(key(&header), key(Path::new(r"C:\p\src\shape.h")));
        let source = new_counterpart(Path::new(r"C:\p\src\box.h"), &exists).unwrap();
        assert_eq!(key(&source), key(Path::new(r"C:\p\src\box.cpp")));
        assert!(new_counterpart(Path::new(r"C:\p\src\util.cpp"), &exists).is_err());
        assert!(new_counterpart(Path::new(r"C:\p\notes.txt"), &exists).is_err());
    }
}
