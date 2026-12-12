//! Debug service (ADR-002): one GDB DAP session at a time, started from the
//! run profile with the validated toolchain's GDB and environment. DAP events
//! go to the UI as `debug://event`; requests come back through
//! `debug_request` (standard DAP or `opcode/*`).

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use opcode_dap::{Options, Session};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, mpsc};

use crate::build::{Build, RunSpecArgs, build_run_spec};
use crate::state::AppState;
use crate::toolchains::{Toolchains, active_arch};
use crate::workspace::Workspace;

pub const EVT: &str = "debug://event";

#[derive(Default)]
pub struct Debugger {
    session: Mutex<Option<(u64, Arc<Session>)>>,
    next: AtomicU64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceBreakpoints {
    pub path: String,
    /// DAP `SourceBreakpoint`s: `{ line, condition?, hitCondition?, logMessage? }`.
    #[serde(default)]
    pub breakpoints: Vec<Value>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StartArgs {
    #[serde(default)]
    profile: Option<String>,
    #[serde(default)]
    file: Option<String>,
    /// Attach to this process instead of launching.
    #[serde(default)]
    pid: Option<u32>,
    /// Program arguments typed in the debug toolbar; replace the run
    /// profile's arguments when given.
    #[serde(default)]
    args: Option<Vec<String>>,
    #[serde(default)]
    breakpoints: Vec<SourceBreakpoints>,
    #[serde(default)]
    function_breakpoints: Vec<Value>,
    #[serde(default)]
    instruction_breakpoints: Vec<Value>,
    #[serde(default)]
    exception_filters: Vec<String>,
    #[serde(default)]
    stop_on_entry: bool,
    /// Run the program in its own console window (interactive input).
    #[serde(default)]
    external_console: bool,
    #[serde(default = "yes")]
    just_my_code: bool,
    /// `intel` or `att` for the disassembly.
    #[serde(default)]
    disassembly_flavor: Option<String>,
}

fn yes() -> bool {
    true
}

async fn current(dbg: &Debugger) -> Result<(u64, Arc<Session>), String> {
    dbg.session
        .lock()
        .await
        .clone()
        .ok_or_else(|| "No debug session is running.".to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn debug_start(
    app: AppHandle,
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    b: State<'_, Build>,
    dbg: State<'_, Debugger>,
    args: StartArgs,
) -> Result<Value, String> {
    if let Some((_, old)) = dbg.session.lock().await.take() {
        old.shutdown().await;
    }
    let arch = active_arch(&state);
    let cfg = tc.config_for(&arch).ok_or_else(|| {
        format!("No validated {arch} toolchain. Open Toolchain Setup and validate it to debug.")
    })?;
    let gdb =
        cfg.tools.get("gdb").map(|t| t.path.clone()).ok_or(
            "GDB is not part of the validated toolchain; install it from Toolchain Setup.",
        )?;
    let spec = match args.pid {
        Some(_) => None,
        None => Some(build_run_spec(
            state.clone(),
            tc.clone(),
            ws.clone(),
            b.clone(),
            RunSpecArgs {
                profile: args.profile.clone(),
                file: args.file.clone(),
            },
        )?),
    };
    let spec = spec.map(|mut s| {
        if let Some(a) = &args.args {
            s.args = a.clone();
        }
        s
    });
    let cwd = spec
        .as_ref()
        .map(|s| s.cwd.clone())
        .or_else(|| ws.root())
        .unwrap_or_else(std::env::temp_dir);
    let mut vars = cfg.environment.variables(&cfg.extra_dirs());
    if let Some(s) = &spec {
        for (k, v) in &s.env {
            vars.push((k.clone(), Some(v.clone())));
        }
    }
    let opts = Options {
        gdb,
        vars,
        cwd: cwd.clone(),
        work: state.paths.home.join("debug"),
    };
    let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
    let session = Session::start(&opts, tx).await?;
    let id = dbg.next.fetch_add(1, Ordering::Relaxed) + 1;
    *dbg.session.lock().await = Some((id, session.clone()));

    // Events → UI. A stop first refreshes the register snapshot, so the
    // registers view sees what changed.
    let ev_app = app.clone();
    let ev_session = session.clone();
    tokio::spawn(async move {
        while let Some(e) = rx.recv().await {
            let name = e["event"].as_str().unwrap_or("").to_string();
            if name == "stopped" {
                ev_session.on_stopped().await;
            }
            let _ = ev_app.emit(
                EVT,
                json!({ "session": id, "event": name, "body": e["body"] }),
            );
            if name == "terminated" && e["body"]["gdbExited"] == true {
                break;
            }
        }
    });

    let caps = session
        .request(
            "initialize",
            json!({
                "clientID": "opcode", "clientName": "Opcode", "adapterID": "gdb",
                "linesStartAt1": true, "columnsStartAt1": true, "pathFormat": "path",
                "supportsMemoryReferences": true, "supportsVariableType": true,
            }),
        )
        .await?;
    if args.external_console {
        session.repl("set new-console on").await?;
    }
    if let Some(f) = &args.disassembly_flavor {
        session
            .custom("opcode/setDisassemblyFlavor", &json!({ "flavor": f }))
            .await?;
    }
    if args.just_my_code {
        let mut skip: Vec<String> = vec![];
        if let Some(root) = cfg.environment.msys2_root() {
            skip.push(root.display().to_string());
        } else if let Some(bin) = cfg.environment.bin_dirs().first().and_then(|b| b.parent()) {
            skip.push(bin.display().to_string());
        }
        session
            .custom("opcode/justMyCode", &json!({ "skip": skip }))
            .await?;
    }
    let launch = match (args.pid, &spec) {
        (Some(pid), _) => session.send("attach", json!({ "pid": pid })).await?,
        (None, Some(s)) => {
            session
                .send(
                    "launch",
                    json!({
                        "program": s.program,
                        "args": s.args,
                        "cwd": s.cwd,
                        // No "env": GDB would replace the program's whole
                        // environment with it. The profile's variables are in
                        // GDB's environment, which the program inherits.
                        "stopAtBeginningOfMainSubprogram": args.stop_on_entry,
                    }),
                )
                .await?
        }
        (None, None) => unreachable!("spec exists without a pid"),
    };
    // The program writes to a pipe, which the C runtime fully buffers and GDB
    // reads by whole lines: printf output would show late or not at all. (An
    // external console is a real console and needs nothing.) GDB handles
    // requests in order, so the program is loaded by now. Best effort: if it
    // fails, the output still arrives, only later.
    if args.pid.is_none() && !args.external_console {
        let _ = session.custom("opcode/unbufferOutput", &json!({})).await;
    }
    let mut bp_results = vec![];
    for sb in &args.breakpoints {
        let r = session
            .request(
                "setBreakpoints",
                json!({ "source": { "path": sb.path }, "breakpoints": sb.breakpoints }),
            )
            .await
            .unwrap_or_else(|e| json!({ "error": e }));
        bp_results.push(json!({ "path": sb.path, "result": r }));
    }
    let fn_results = session
        .request(
            "setFunctionBreakpoints",
            json!({ "breakpoints": args.function_breakpoints }),
        )
        .await
        .unwrap_or_else(|e| json!({ "error": e }));
    if !args.instruction_breakpoints.is_empty() {
        let _ = session
            .request(
                "setInstructionBreakpoints",
                json!({ "breakpoints": args.instruction_breakpoints }),
            )
            .await;
    }
    session
        .request(
            "setExceptionBreakpoints",
            json!({ "filters": args.exception_filters }),
        )
        .await?;
    session.request("configurationDone", json!({})).await?;
    let resp = tokio::time::timeout(Duration::from_secs(60), launch)
        .await
        .map_err(|_| "GDB did not start the program within 60 s.".to_string())?
        .map_err(|_| "GDB exited while starting the program.".to_string())?;
    if let Err(e) = opcode_dap::response_body(
        if args.pid.is_some() {
            "attach"
        } else {
            "launch"
        },
        resp,
    ) {
        if let Some((_, s)) = dbg.session.lock().await.take() {
            s.shutdown().await;
        }
        return Err(e);
    }
    Ok(json!({
        "session": id,
        "capabilities": caps,
        "breakpoints": bp_results,
        "functionBreakpoints": fn_results,
        "program": spec.as_ref().map(|s| s.program.clone()),
        "title": spec.as_ref().map(|s| s.title.clone()).unwrap_or_else(|| format!("process {}", args.pid.unwrap_or(0))),
        "arch": arch,
    }))
}

/// A DAP request (`stackTrace`, `next`, ...) or an `opcode/*` request.
#[tauri::command]
pub async fn debug_request(
    dbg: State<'_, Debugger>,
    command: String,
    args: Option<Value>,
) -> Result<Value, String> {
    let (_, s) = current(&dbg).await?;
    let args = args.unwrap_or_else(|| json!({}));
    if command.starts_with("opcode/") {
        s.custom(&command, &args).await
    } else {
        s.request(&command, args).await
    }
}

#[tauri::command]
pub async fn debug_stop(dbg: State<'_, Debugger>) -> Result<(), String> {
    if let Some((_, s)) = dbg.session.lock().await.take() {
        s.shutdown().await;
    }
    Ok(())
}

/// Running processes for "Attach to Process" (`tasklist`).
#[tauri::command]
pub async fn debug_processes() -> Result<Vec<Value>, String> {
    let mut cmd = tokio::process::Command::new("tasklist");
    cmd.args(["/fo", "csv", "/nh"]);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(parse_tasklist(&text))
}

pub fn parse_tasklist(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|l| {
            let cols: Vec<&str> = l.split("\",\"").map(|c| c.trim_matches('"')).collect();
            let pid: u32 = cols.get(1)?.parse().ok()?;
            Some(json!({ "name": cols[0], "pid": pid, "memory": cols.get(4).copied().unwrap_or("") }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::parse_tasklist;

    #[test]
    fn parses_tasklist_csv() {
        let t = "\"System Idle Process\",\"0\",\"Services\",\"0\",\"8 K\"\r\n\"demo.exe\",\"4242\",\"Console\",\"1\",\"3,120 K\"\r\n";
        let p = parse_tasklist(t);
        assert_eq!(p.len(), 2);
        assert_eq!(p[1]["name"], "demo.exe");
        assert_eq!(p[1]["pid"], 4242);
        assert_eq!(p[1]["memory"], "3,120 K");
    }
}
