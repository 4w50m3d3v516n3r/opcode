//! The IDE's MCP server (spec section 10, ADR-004). Claude Code starts
//! `opcode.exe --mcp <pipe> <session>` from the generated `--mcp-config`;
//! that process only relays stdio to a named pipe served here. The pipe
//! exists only while a Claude session runs, refuses remote clients and gets
//! the default DACL (the current user, SYSTEM and administrators).
//!
//! Tool calls go to the UI (`mcp://call`), which owns editors, diagnostics,
//! the debugger and the plugin host, asks for approval where a tool changes
//! something, and answers with `mcp_reply`.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::sync::{mpsc, oneshot};

pub const EVT_CALL: &str = "mcp://call";
/// Approvals wait for the user; everything else answers quickly.
const CALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);
pub const PROTOCOL_VERSION: &str = "2025-06-18";

#[derive(Default)]
pub struct Mcp {
    server: Mutex<Option<(String, tauri::async_runtime::JoinHandle<()>)>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next: AtomicU64,
}

/// (name, mutating, description, input schema)
fn tool_defs() -> Vec<(&'static str, bool, &'static str, Value)> {
    let obj = |props: Value, required: &[&str]| json!({ "type": "object", "properties": props, "required": required });
    let none = || json!({ "type": "object", "properties": {} });
    let plugin = || {
        obj(
            json!({ "id": { "type": "string", "description": "Plugin id (the folder name in plugins-dev)" } }),
            &["id"],
        )
    };
    vec![
        (
            "list_commands",
            false,
            "List every command on Opcode's Command Bus (id, title, category, owner).",
            none(),
        ),
        (
            "run_command",
            true,
            "Run a command on the Command Bus with optional arguments. Needs the user's approval.",
            obj(
                json!({ "id": { "type": "string" }, "args": { "description": "Command arguments (JSON)" } }),
                &["id"],
            ),
        ),
        (
            "get_diagnostics",
            false,
            "Problems (errors, warnings) per file from compilers, language servers and plugins.",
            obj(
                json!({ "path": { "type": "string", "description": "Only this file" } }),
                &[],
            ),
        ),
        (
            "get_build_log",
            false,
            "The last build's log: sections, result, problems.",
            obj(
                json!({ "lines": { "type": "integer", "description": "Last N lines per section (default 200)" } }),
                &[],
            ),
        ),
        (
            "read_open_editors",
            false,
            "Open editors: path, language, unsaved changes, and the text of the active one.",
            none(),
        ),
        (
            "get_selection",
            false,
            "The active editor's file, language, selection range and selected text.",
            none(),
        ),
        (
            "get_debug_state",
            false,
            "Debugger state: status, stop reason, call stack, registers and disassembly around RIP/EIP.",
            none(),
        ),
        (
            "plugin_scaffold",
            true,
            "Create a plugin workspace in plugins-dev (manifest, extension.js, typings, guide).",
            obj(
                json!({ "name": { "type": "string" }, "description": { "type": "string" } }),
                &["name"],
            ),
        ),
        (
            "plugin_validate",
            false,
            "Check a plugin's manifest, files and permissions, and that its main module parses. Returns errors and warnings.",
            plugin(),
        ),
        (
            "plugin_load",
            true,
            "Load (or re-load) a plugin from plugins-dev into the running IDE and activate it. Returns its status and log.",
            plugin(),
        ),
        (
            "plugin_reload",
            true,
            "Hot-reload an active plugin (deactivate, start a fresh worker).",
            plugin(),
        ),
        ("plugin_unload", true, "Deactivate a plugin.", plugin()),
        (
            "plugin_logs",
            false,
            "The plugin's log (activation, errors, its own log output).",
            obj(
                json!({ "id": { "type": "string" }, "lines": { "type": "integer" } }),
                &["id"],
            ),
        ),
        (
            "run_plugin_tests",
            true,
            "Run the plugin's `tests` export inside the IDE and return each test's result.",
            plugin(),
        ),
        (
            "approve",
            false,
            "Opcode's permission prompt for Claude Code (--permission-prompt-tool). Not for direct use.",
            obj(
                json!({ "tool_name": { "type": "string" }, "input": { "type": "object" }, "tool_use_id": { "type": "string" } }),
                &["tool_name", "input"],
            ),
        ),
    ]
}

pub fn tools_payload() -> Value {
    Value::Array(
        tool_defs()
            .into_iter()
            .map(|(name, mutating, description, schema)| {
                json!({
                    "name": name,
                    "description": description,
                    "inputSchema": schema,
                    "annotations": { "readOnlyHint": !mutating, "destructiveHint": false },
                })
            })
            .collect(),
    )
}

pub fn is_mutating(tool: &str) -> bool {
    tool_defs().iter().any(|(n, m, _, _)| *n == tool && *m)
}

fn random_suffix() -> String {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0),
    );
    format!("{:016x}", h.finish())
}

impl Mcp {
    /// Start the pipe server if it is not running; returns the pipe name.
    pub fn ensure(&self, app: &AppHandle) -> Result<String, String> {
        let mut g = self.server.lock().unwrap();
        if let Some((name, _)) = g.as_ref() {
            return Ok(name.clone());
        }
        let name = format!(
            r"\\.\pipe\opcode-mcp-{}-{}",
            std::process::id(),
            random_suffix()
        );
        let first = ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true)
            .create(&name)
            .map_err(|e| format!("MCP pipe: {e}"))?;
        let app2 = app.clone();
        let name2 = name.clone();
        let task = tauri::async_runtime::spawn(async move {
            let mut server = first;
            loop {
                if server.connect().await.is_err() {
                    break;
                }
                let next = match ServerOptions::new()
                    .reject_remote_clients(true)
                    .create(&name2)
                {
                    Ok(s) => s,
                    Err(_) => break,
                };
                let conn = std::mem::replace(&mut server, next);
                let app3 = app2.clone();
                tauri::async_runtime::spawn(async move { serve(app3, conn).await });
            }
        });
        *g = Some((name.clone(), task));
        Ok(name)
    }

    /// Close the pipe (no Claude session left).
    pub fn stop(&self) {
        if let Some((_, task)) = self.server.lock().unwrap().take() {
            task.abort();
        }
    }

    async fn call_ui(
        &self,
        app: &AppHandle,
        session: &str,
        tool: &str,
        args: Value,
    ) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let _ = app.emit(
            EVT_CALL,
            json!({ "callId": id, "session": session, "tool": tool, "args": args, "mutating": is_mutating(tool) }),
        );
        let r = tokio::time::timeout(CALL_TIMEOUT, rx).await;
        self.pending.lock().unwrap().remove(&id);
        match r {
            Ok(Ok(v)) => v,
            Ok(Err(_)) => Err("the IDE window closed".into()),
            Err(_) => Err(format!("{tool} timed out")),
        }
    }
}

/// One Claude Code MCP connection (newline-delimited JSON-RPC).
async fn serve(app: AppHandle, conn: NamedPipeServer) {
    let (read, mut write) = tokio::io::split(conn);
    let mut lines = BufReader::new(read).lines();
    let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        while let Some(v) = rx.recv().await {
            let mut line = v.to_string();
            line.push('\n');
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
            let _ = write.flush().await;
        }
    });
    // The relay announces the Claude session first.
    let mut session = String::new();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(s) = msg["opcodeSession"].as_str() {
            session = s.to_string();
            continue;
        }
        let Some(id) = msg.get("id").cloned() else {
            continue; // a notification
        };
        let method = msg["method"].as_str().unwrap_or("").to_string();
        let reply = |result: Result<Value, (i64, String)>| match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err((code, message)) => {
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
            }
        };
        match method.as_str() {
            "initialize" => {
                let version = msg["params"]["protocolVersion"]
                    .as_str()
                    .unwrap_or(PROTOCOL_VERSION)
                    .to_string();
                let _ = tx.send(reply(Ok(json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "opcode", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "Tools of the running Opcode IDE. Tools that change something ask the user first.",
                }))));
            }
            "ping" => {
                let _ = tx.send(reply(Ok(json!({}))));
            }
            "tools/list" => {
                let _ = tx.send(reply(Ok(json!({ "tools": tools_payload() }))));
            }
            "tools/call" => {
                let tool = msg["params"]["name"].as_str().unwrap_or("").to_string();
                let args = msg["params"]["arguments"].clone();
                let app2 = app.clone();
                let tx2 = tx.clone();
                let session2 = session.clone();
                tokio::spawn(async move {
                    let known = tool_defs().iter().any(|(n, ..)| *n == tool);
                    let r = if known {
                        app2.state::<Mcp>()
                            .call_ui(&app2, &session2, &tool, args)
                            .await
                    } else {
                        Err(format!("unknown tool {tool}"))
                    };
                    let result = match r {
                        Ok(v) => json!({
                            "content": [{ "type": "text", "text": v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()) }],
                            "isError": false,
                        }),
                        Err(e) => {
                            json!({ "content": [{ "type": "text", "text": e }], "isError": true })
                        }
                    };
                    let _ = tx2.send(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
                });
            }
            _ => {
                let _ = tx.send(reply(Err((-32601, format!("method not found: {method}")))));
            }
        }
    }
    drop(tx);
    let _ = writer.await;
}

/// The UI's answer to a tool call.
#[tauri::command]
pub fn mcp_reply(mcp: State<'_, Mcp>, call_id: u64, ok: bool, value: Value) {
    if let Some(tx) = mcp.pending.lock().unwrap().remove(&call_id) {
        let _ = tx.send(if ok {
            Ok(value)
        } else {
            Err(value
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| value.to_string()))
        });
    }
}

#[tauri::command]
pub fn mcp_tools() -> Value {
    tools_payload()
}

/// `opcode.exe --mcp <pipe> <session>`: relay stdio ⇄ the IDE's pipe.
pub fn relay_cli() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some("--mcp") {
        return None;
    }
    let (Some(pipe), session) = (args.next(), args.next().unwrap_or_default()) else {
        eprintln!("usage: opcode --mcp <pipe> <session>");
        return Some(2);
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    Some(rt.block_on(async move {
        let client = match ClientOptions::new().open(&pipe) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("Opcode's MCP pipe is not available ({e}). Is the Claude panel open?");
                return 1;
            }
        };
        let (mut pr, mut pw) = tokio::io::split(client);
        let hello = format!("{}\n", json!({ "opcodeSession": session }));
        if pw.write_all(hello.as_bytes()).await.is_err() {
            return 1;
        }
        let up = async {
            let _ = tokio::io::copy(&mut tokio::io::stdin(), &mut pw).await;
            let _ = pw.shutdown().await;
        };
        let down = async {
            let mut out = tokio::io::stdout();
            let _ = tokio::io::copy(&mut pr, &mut out).await;
        };
        // Either side closing ends the relay (Claude Code exited, or the IDE closed the pipe).
        tokio::select! { _ = up => {}, _ = down => {} }
        0
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_cover_the_spec_list() {
        let names: Vec<String> = tools_payload()
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect();
        for t in [
            "list_commands",
            "run_command",
            "get_diagnostics",
            "get_build_log",
            "read_open_editors",
            "get_selection",
            "get_debug_state",
            "plugin_scaffold",
            "plugin_validate",
            "plugin_load",
            "plugin_reload",
            "plugin_unload",
            "plugin_logs",
            "run_plugin_tests",
        ] {
            assert!(names.contains(&t.to_string()), "{t}");
        }
        assert!(is_mutating("run_command") && is_mutating("plugin_load"));
        assert!(!is_mutating("get_selection") && !is_mutating("plugin_logs"));
    }
}
