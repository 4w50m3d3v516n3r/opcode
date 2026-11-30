//! Auto-update (spec section 15, M7; ADR-014): Tauri's updater with
//! Opcode's minisign public key. The endpoint is the `updates.endpoint`
//! setting (empty = updates off). Packages are verified against the public
//! key before anything runs; HTTPS is required for the endpoint and the
//! download, except on this machine (localhost, for testing).

use std::sync::Mutex;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

use crate::state::AppState;

pub const EVT_PROGRESS: &str = "updates://progress";

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<Update>>,
    downloaded: Mutex<Option<Vec<u8>>>,
}

/// HTTPS, or plain HTTP on the loopback interface only.
pub fn allowed(url: &Url) -> bool {
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

fn endpoint(state: &AppState) -> Result<Option<Url>, String> {
    let raw = state
        .settings
        .lock()
        .unwrap()
        .get("updates.endpoint")
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    if raw.trim().is_empty() {
        return Ok(None);
    }
    let url = Url::parse(raw.trim()).map_err(|e| format!("updates.endpoint: {e}"))?;
    if !allowed(&url) {
        return Err("updates.endpoint must use https (http only for localhost)".into());
    }
    Ok(Some(url))
}

/// Is there a newer Opcode? Remembers the update for download/install.
#[tauri::command]
pub async fn updates_check(
    app: AppHandle,
    state: State<'_, AppState>,
    up: State<'_, Updates>,
) -> Result<Value, String> {
    let current = env!("CARGO_PKG_VERSION");
    let Some(url) = endpoint(&state)? else {
        return Ok(json!({ "enabled": false, "current": current }));
    };
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let found = updater
        .check()
        .await
        .map_err(|e| format!("update check failed: {e}"))?;
    *up.downloaded.lock().unwrap() = None;
    match found {
        Some(u) => {
            if !allowed(&u.download_url) {
                return Err(format!(
                    "refusing an update download over {}",
                    u.download_url.scheme()
                ));
            }
            let v = json!({
                "enabled": true, "available": true, "current": u.current_version, "version": u.version,
                "notes": u.body, "date": u.date.map(|d| d.to_string()),
            });
            *up.pending.lock().unwrap() = Some(u);
            Ok(v)
        }
        None => {
            *up.pending.lock().unwrap() = None;
            Ok(json!({ "enabled": true, "available": false, "current": current }))
        }
    }
}

/// Download the update and verify its signature (nothing is installed).
#[tauri::command]
pub async fn updates_download(app: AppHandle, up: State<'_, Updates>) -> Result<Value, String> {
    let update = up
        .pending
        .lock()
        .unwrap()
        .clone()
        .ok_or("check for updates first")?;
    let mut received = 0usize;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk;
                let _ = app.emit(
                    EVT_PROGRESS,
                    json!({ "received": received, "total": total }),
                );
            },
            || {},
        )
        .await
        .map_err(|e| format!("update download failed: {e}"))?;
    let len = bytes.len();
    *up.downloaded.lock().unwrap() = Some(bytes);
    Ok(json!({ "version": update.version, "bytes": len, "verified": true }))
}

/// Run the downloaded (verified) installer, then restart into the new version.
#[tauri::command]
pub async fn updates_install(app: AppHandle, up: State<'_, Updates>) -> Result<(), String> {
    let update = up
        .pending
        .lock()
        .unwrap()
        .clone()
        .ok_or("check for updates first")?;
    let bytes = up
        .downloaded
        .lock()
        .unwrap()
        .take()
        .ok_or("download the update first")?;
    update
        .install(bytes)
        .map_err(|e| format!("update install failed: {e}"))?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_only_except_localhost() {
        let ok = |s: &str| allowed(&Url::parse(s).unwrap());
        assert!(ok("https://updates.example.org/latest.json"));
        assert!(ok("http://127.0.0.1:8123/latest.json"));
        assert!(ok("http://localhost/latest.json"));
        assert!(!ok("http://updates.example.org/latest.json"));
        assert!(!ok("http://127.0.0.1.evil.org/latest.json"));
        assert!(!ok("file:///C:/x/latest.json"));
    }
}
