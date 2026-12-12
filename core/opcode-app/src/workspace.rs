//! Workspace IPC: the open folder, file operations, the file watcher and
//! search. Logic lives in `opcode_core::{workspace, search}`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use opcode_core::search::{self, SearchQuery};
use opcode_core::workspace::{self, DirEntry, Encoding, TextFile};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

pub const EVT_FS_CHANGED: &str = "fs://changed";
pub const EVT_WORKSPACE: &str = "workspace://changed";
pub const EVT_SEARCH_RESULT: &str = "search://result";
pub const EVT_SEARCH_DONE: &str = "search://done";

#[derive(Default)]
pub struct Workspace {
    root: Mutex<Option<PathBuf>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    searches: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    next_search: AtomicU64,
}

impl Workspace {
    pub fn root(&self) -> Option<PathBuf> {
        self.root.lock().unwrap().clone()
    }

    pub fn open(&self, app: &AppHandle, path: &Path) -> Result<Value, String> {
        let root = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let root = strip_verbatim(root);
        if !root.is_dir() {
            return Err(format!("{} is not a folder", root.display()));
        }
        *self.watcher.lock().unwrap() = Some(start_watcher(app.clone(), &root)?);
        *self.root.lock().unwrap() = Some(root.clone());
        let info = workspace_info(&root);
        let _ = app.emit(EVT_WORKSPACE, info.clone());
        Ok(info)
    }
}

/// The real path of a file or folder: symbolic links, junctions and `..`
/// resolved. The compiler writes the real path into the debug info, because
/// an opened folder is resolved too. A file reached through a link to
/// another drive (`F:\src` → `E:\src`) otherwise names a file GDB does not
/// know. Network shares (`\\?\UNC\...`) and paths that cannot be resolved
/// come back unchanged.
pub fn resolve_path(path: &Path) -> PathBuf {
    match std::fs::canonicalize(path).map(strip_verbatim) {
        Ok(p) if !p.starts_with(r"\\?\") => p,
        _ => path.to_path_buf(),
    }
}

/// `canonicalize` on Windows returns `\\?\C:\...`; tools and users expect `C:\...`.
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => p,
    }
}

pub fn workspace_info(root: &Path) -> Value {
    json!({
        "root": root,
        "name": root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| root.display().to_string()),
    })
}

fn start_watcher(app: AppHandle, root: &Path) -> Result<notify::RecommendedWatcher, String> {
    let (tx, rx) = std::sync::mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            for p in ev.paths {
                let _ = tx.send(p);
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    // Coalesce bursts (builds, git checkouts) into one event per 150 ms.
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut batch = vec![first];
            while let Ok(p) = rx.recv_timeout(Duration::from_millis(150)) {
                batch.push(p);
                if batch.len() > 5000 {
                    break;
                }
            }
            batch.retain(|p| !p.components().any(|c| c.as_os_str() == ".git"));
            batch.sort();
            batch.dedup();
            if !batch.is_empty() {
                let _ = app.emit(EVT_FS_CHANGED, json!({ "paths": batch }));
            }
        }
    });
    Ok(watcher)
}

#[tauri::command]
pub fn workspace_open(
    app: AppHandle,
    ws: State<'_, Workspace>,
    state: State<'_, crate::state::AppState>,
    path: PathBuf,
) -> Result<Value, String> {
    let info = ws.open(&app, &path)?;
    if let Some(root) = info["root"].as_str() {
        let _ = state
            .settings
            .lock()
            .unwrap()
            .set("workspace.lastFolder", Some(json!(root)));
    }
    Ok(info)
}

#[tauri::command]
pub fn fs_list(path: PathBuf) -> Result<Vec<DirEntry>, String> {
    workspace::list_dir(&path).map_err(|e| e.to_string())
}

/// The real path of `path` (see [`resolve_path`]).
#[tauri::command]
pub fn fs_resolve(path: PathBuf) -> PathBuf {
    resolve_path(&path)
}

#[tauri::command]
pub fn fs_read(path: PathBuf) -> Result<TextFile, String> {
    workspace::read_text(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_write(path: PathBuf, text: String, encoding: Encoding) -> Result<(), String> {
    workspace::write_text(&path, &text, encoding).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_create(path: PathBuf, dir: bool) -> Result<(), String> {
    if path.exists() {
        return Err(format!("{} already exists", path.display()));
    }
    if dir {
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())
    } else {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, "").map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn fs_rename(from: PathBuf, to: PathBuf) -> Result<(), String> {
    if to.exists() {
        return Err(format!("{} already exists", to.display()));
    }
    std::fs::rename(&from, &to).map_err(|e| e.to_string())
}

/// Delete to the Recycle Bin, never permanently.
#[tauri::command]
pub fn fs_delete(path: PathBuf) -> Result<(), String> {
    trash::delete(&path).map_err(|e| e.to_string())
}

/// What Windows' File Explorer opens: a folder itself, or a file's folder
/// with the file selected. It reads its command line its own way: the quotes
/// go around the path only, and only backslashes are separators.
fn reveal_arguments(path: &std::path::Path, dir: bool) -> String {
    let p = path.to_string_lossy().replace('/', "\\");
    if dir {
        format!("\"{p}\"")
    } else {
        format!("/select,\"{p}\"")
    }
}

/// Show a file or folder in Windows' File Explorer.
#[tauri::command]
pub fn fs_reveal(path: PathBuf) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if !path.exists() {
        return Err(format!("{} does not exist", path.display()));
    }
    std::process::Command::new("explorer.exe")
        .raw_arg(reveal_arguments(&path, path.is_dir()))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fs_walk(
    ws: State<'_, Workspace>,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let root = ws.root().ok_or("no folder is open")?;
    let limit = limit.unwrap_or(200_000);
    tauri::async_runtime::spawn_blocking(move || workspace::walk_files(&root, limit))
        .await
        .map_err(|e| e.to_string())
}

/// Start a search; results stream as `search://result`, then `search://done`.
#[tauri::command]
pub fn search_start(
    app: AppHandle,
    ws: State<'_, Workspace>,
    query: SearchQuery,
    max: Option<usize>,
) -> Result<u64, String> {
    let root = ws.root().ok_or("no folder is open")?;
    let id = ws.next_search.fetch_add(1, Ordering::Relaxed) + 1;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut all = ws.searches.lock().unwrap();
        for c in all.values() {
            c.store(true, Ordering::Relaxed); // one search at a time
        }
        all.insert(id, cancel.clone());
    }
    std::thread::spawn(move || {
        let emit_app = app.clone();
        let result = search::search(&root, &query, max.unwrap_or(20_000), cancel, move |file| {
            let _ = emit_app.emit(EVT_SEARCH_RESULT, json!({ "id": id, "file": file }));
        });
        let payload = match result {
            Ok(summary) => json!({ "id": id, "summary": summary }),
            Err(error) => json!({ "id": id, "error": error }),
        };
        let _ = app.emit(EVT_SEARCH_DONE, payload);
    });
    Ok(id)
}

#[tauri::command]
pub fn search_cancel(ws: State<'_, Workspace>, id: u64) {
    if let Some(c) = ws.searches.lock().unwrap().remove(&id) {
        c.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn reveal_selects_a_file_and_opens_a_folder() {
        assert_eq!(
            reveal_arguments(Path::new("C:/my project/a, b.c"), false),
            r#"/select,"C:\my project\a, b.c""#
        );
        assert_eq!(
            reveal_arguments(Path::new(r"C:\my project"), true),
            r#""C:\my project""#
        );
    }
}
