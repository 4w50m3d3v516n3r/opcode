//! Debug sessions (ADR-002): `gdb -i dap` behind a thin proxy. Standard DAP
//! requests pass through; `opcode/*` requests fill GDB's gaps through
//! `evaluate` (CLI and Python, see `opcode_gdb.py`). The proxy also keeps
//! register snapshots per stop: what changed, and a short history ("step
//! history", not reverse debugging).

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{Mutex, mpsc, oneshot};

pub mod parse;

const HELPER: &str = include_str!("opcode_gdb.py");
/// Just My Code: functions of the C++ runtime, skipped by name (a GDB regex).
const STD_FUNCTIONS: &str = "^(std|__gnu_cxx|__cxxabiv1)::";
const MARK: &str = "@@OPCODE@@";
const HISTORY: usize = 64;
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct Options {
    pub gdb: PathBuf,
    /// Environment for GDB (and the debuggee): the toolchain's variables.
    pub vars: Vec<(String, Option<String>)>,
    pub cwd: PathBuf,
    /// Folder for the helper module.
    pub work: PathBuf,
}

type Pending = Arc<std::sync::Mutex<HashMap<i64, oneshot::Sender<Value>>>>;

/// One register snapshot (name → display value) at a stop.
#[derive(Debug, Clone, Default)]
struct Snapshot {
    pc: String,
    values: BTreeMap<String, String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub step: u64,
    pub pc: String,
    /// (register, before, after)
    pub changed: Vec<(String, String, String)>,
}

#[derive(Default)]
struct Registers {
    previous: Option<Snapshot>,
    current: Option<Snapshot>,
    history: VecDeque<HistoryEntry>,
    steps: u64,
}

pub struct Session {
    stdin: Mutex<ChildStdin>,
    next_seq: AtomicI64,
    pending: Pending,
    child: Mutex<Option<Child>>,
    pub pid: Option<u32>,
    exited: Arc<AtomicBool>,
    registers: Mutex<Registers>,
    work: PathBuf,
    helper_loaded: AtomicBool,
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

impl Session {
    /// Start `gdb -i dap`; every DAP event goes to `events`. When GDB exits,
    /// a `terminated` event with `{"gdbExited": true}` is sent.
    pub async fn start(
        opts: &Options,
        events: mpsc::UnboundedSender<Value>,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = tokio::process::Command::new(&opts.gdb);
        cmd.args(["-i", "dap", "-q", "-nx"])
            .current_dir(&opts.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (k, v) in &opts.vars {
            match v {
                Some(v) => cmd.env(k, v),
                None => cmd.env_remove(k),
            };
        }
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("could not start GDB ({}): {e}", opts.gdb.display()))?;
        let stdin = child.stdin.take().expect("piped");
        let stdout = child.stdout.take().expect("piped");
        let stderr = child.stderr.take().expect("piped");
        let pending: Pending = Arc::default();
        let exited = Arc::new(AtomicBool::new(false));

        let p2 = pending.clone();
        let ex2 = exited.clone();
        let ev2 = events.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(stdout);
            while let Ok(Some(msg)) = opcode_lsp_host::read_message(&mut r).await {
                match msg["type"].as_str() {
                    Some("response") => {
                        let seq = msg["request_seq"].as_i64().unwrap_or(-1);
                        if let Some(tx) = p2.lock().unwrap().remove(&seq) {
                            let _ = tx.send(msg);
                        }
                    }
                    Some("event") => {
                        let _ = ev2.send(msg);
                    }
                    _ => {}
                }
            }
            ex2.store(true, Ordering::SeqCst);
            p2.lock().unwrap().clear(); // waiting requests fail
            let _ = ev2.send(
                json!({ "type": "event", "event": "terminated", "body": { "gdbExited": true } }),
            );
        });
        // GDB's own stderr (startup problems, Python errors) as console output.
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let _ = events.send(json!({
                    "type": "event", "event": "output",
                    "body": { "category": "stderr", "output": format!("{l}\n") }
                }));
            }
        });
        let pid = child.id();
        Ok(Arc::new(Self {
            stdin: Mutex::new(stdin),
            next_seq: AtomicI64::new(1),
            pending,
            child: Mutex::new(Some(child)),
            pid,
            exited,
            registers: Mutex::default(),
            work: opts.work.clone(),
            helper_loaded: AtomicBool::new(false),
        }))
    }

    pub fn is_alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst)
    }

    /// Send a request; the returned receiver yields the raw response.
    pub async fn send(
        &self,
        command: &str,
        args: Value,
    ) -> Result<oneshot::Receiver<Value>, String> {
        if !self.is_alive() {
            return Err("the debugger is not running".into());
        }
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(seq, tx);
        let msg = json!({ "seq": seq, "type": "request", "command": command, "arguments": args });
        let bytes = opcode_lsp_host::frame(&msg);
        let mut w = self.stdin.lock().await;
        w.write_all(&bytes).await.map_err(|e| e.to_string())?;
        w.flush().await.map_err(|e| e.to_string())?;
        Ok(rx)
    }

    /// The response body of a request, or its error message.
    pub async fn request(&self, command: &str, args: Value) -> Result<Value, String> {
        let rx = self.send(command, args).await?;
        let resp = tokio::time::timeout(REQUEST_TIMEOUT, rx)
            .await
            .map_err(|_| {
                format!(
                    "{command}: GDB did not answer within {} s",
                    REQUEST_TIMEOUT.as_secs()
                )
            })?
            .map_err(|_| format!("{command}: the debugger exited"))?;
        response_body(command, resp)
    }

    /// A GDB CLI command through `evaluate` (context `repl`); its output.
    pub async fn repl(&self, command: &str) -> Result<String, String> {
        if command.contains(['\n', '\r']) {
            return Err("one command per line".into());
        }
        let body = self
            .request(
                "evaluate",
                json!({ "expression": command, "context": "repl" }),
            )
            .await?;
        Ok(body["result"].as_str().unwrap_or_default().to_string())
    }

    async fn ensure_helper(&self) -> Result<(), String> {
        if self.helper_loaded.load(Ordering::SeqCst) {
            return Ok(());
        }
        std::fs::create_dir_all(&self.work).map_err(|e| e.to_string())?;
        std::fs::write(self.work.join("opcode_gdb.py"), HELPER).map_err(|e| e.to_string())?;
        let dir = self.work.display().to_string().replace('\\', "/");
        self.repl(&format!(
            "python import sys, importlib; sys.path.insert(0, r'{dir}'); import opcode_gdb; importlib.reload(opcode_gdb)"
        ))
        .await?;
        self.helper_loaded.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// Call a helper function (`registers(0)`) and parse its JSON.
    pub async fn py(&self, call: &str) -> Result<Value, String> {
        self.ensure_helper().await?;
        let out = self.repl(&format!("python opcode_gdb.{call}")).await?;
        let line = out
            .lines()
            .find_map(|l| l.strip_prefix(MARK))
            .ok_or_else(|| format!("GDB helper {call} failed: {}", out.trim()))?;
        serde_json::from_str(line).map_err(|e| format!("GDB helper {call}: {e}"))
    }

    /// After a `stopped` event: take a register snapshot and record what
    /// changed since the previous stop.
    pub async fn on_stopped(&self) {
        let Ok(regs) = self.py("registers(0)").await else {
            return;
        };
        let snap = snapshot(&regs);
        let mut r = self.registers.lock().await;
        r.steps += 1;
        let changed = match &r.current {
            Some(prev) => diff(prev, &snap),
            None => vec![],
        };
        let step = r.steps;
        if !changed.is_empty() || r.current.is_some() {
            r.history.push_back(HistoryEntry {
                step,
                pc: snap.pc.clone(),
                changed,
            });
            while r.history.len() > HISTORY {
                r.history.pop_front();
            }
        }
        r.previous = r.current.take();
        r.current = Some(snap);
    }

    /// `opcode/*` requests (ADR-002 §2).
    pub async fn custom(&self, command: &str, args: &Value) -> Result<Value, String> {
        let arg_str = |k: &str| args[k].as_str().map(str::to_string);
        let arg_u64 = |k: &str| args[k].as_u64();
        match command {
            "opcode/registers" => {
                let level = arg_u64("level").unwrap_or(0);
                let mut regs = self.py(&format!("registers({level})")).await?;
                if level == 0 {
                    let r = self.registers.lock().await;
                    if let (Some(prev), Some(cur)) = (&r.previous, &r.current) {
                        let names: Vec<String> = diff(prev, cur).into_iter().map(|c| c.0).collect();
                        regs["changed"] = json!(names);
                    }
                }
                Ok(regs)
            }
            "opcode/registerHistory" => {
                let r = self.registers.lock().await;
                Ok(
                    json!({ "entries": r.history, "note": "Step history from register snapshots; this is not reverse debugging." }),
                )
            }
            "opcode/setRegister" => {
                let name = arg_str("name").ok_or("missing name")?;
                let value = arg_str("value").ok_or("missing value")?;
                let target =
                    parse::register_lvalue(&name, arg_str("lane").as_deref(), arg_u64("index"))?;
                parse::check_value(&value)?;
                self.repl(&format!("set var {target} = {value}")).await?;
                // The edit is not a "change by stepping": refresh the snapshot.
                if let Ok(regs) = self.py("registers(0)").await {
                    let mut r = self.registers.lock().await;
                    let snap = snapshot(&regs);
                    if let Some(cur) = r.current.as_mut() {
                        *cur = snap;
                    }
                }
                Ok(json!({}))
            }
            "opcode/stack" => {
                let count = arg_u64("count").unwrap_or(48).clamp(4, 512);
                self.py(&format!("stack({count})")).await
            }
            "opcode/frames" => self.py("frame_info(64)").await,
            "opcode/region" => {
                let addr = parse::address(&arg_str("address").ok_or("missing address")?)?;
                self.py(&format!("region({addr})")).await
            }
            "opcode/modules" => self.py("modules()").await,
            "opcode/disassemblyStart" => {
                let addr = parse::address(&arg_str("address").ok_or("missing address")?)?;
                self.py(&format!("disassembly_start({addr})")).await
            }
            "opcode/setDisassemblyFlavor" => {
                let flavor = match arg_str("flavor").as_deref() {
                    Some("intel") => "intel",
                    Some("att") => "att",
                    _ => return Err("flavor must be intel or att".into()),
                };
                self.repl(&format!("set disassembly-flavor {flavor}"))
                    .await?;
                Ok(json!({}))
            }
            "opcode/lineAddress" => {
                let path = arg_str("path").ok_or("missing path")?;
                let line = arg_u64("line").ok_or("missing line")?;
                self.line_address(&path, line)
                    .await
                    .map(|a| json!({ "address": a }))
            }
            "opcode/setPc" => {
                let addr = match (arg_str("address"), arg_str("path"), arg_u64("line")) {
                    (Some(a), _, _) => format!("0x{:x}", parse::address(&a)?),
                    (None, Some(p), Some(l)) => self.line_address(&p, l).await?,
                    _ => return Err("give an address or a path and line".into()),
                };
                self.repl(&format!("set var $pc = {addr}")).await?;
                Ok(json!({ "address": addr }))
            }
            "opcode/runTo" => {
                let path = arg_str("path").ok_or("missing path")?;
                let line = arg_u64("line").ok_or("missing line")?;
                let thread = args["threadId"].as_i64().unwrap_or(1);
                self.repl(&format!(
                    "tbreak {}",
                    parse::explicit_location(&path, line)?
                ))
                .await?;
                self.request("continue", json!({ "threadId": thread }))
                    .await
            }
            "opcode/watch" => {
                let expr = arg_str("expression").ok_or("missing expression")?;
                parse::check_value(&expr)?;
                let kind = match arg_str("access").as_deref() {
                    Some("read") => "rwatch",
                    Some("readWrite") => "awatch",
                    _ => "watch",
                };
                let out = self.repl(&format!("{kind} {expr}")).await?;
                let id = parse::watchpoint_number(&out).ok_or_else(|| out.trim().to_string())?;
                Ok(json!({ "id": id, "message": out.trim() }))
            }
            "opcode/unwatch" => {
                let id = arg_u64("id").ok_or("missing id")?;
                self.repl(&format!("delete {id}")).await?;
                Ok(json!({}))
            }
            "opcode/schedulerLocking" => {
                let on = args["on"].as_bool().unwrap_or(false);
                self.repl(&format!(
                    "set scheduler-locking {}",
                    if on { "step" } else { "off" }
                ))
                .await?;
                Ok(json!({}))
            }
            // Program output reaches the Debug Console as it is written, not
            // when the program ends (see unbuffer_output in opcode_gdb.py).
            "opcode/unbufferOutput" => self.py("unbuffer_output()").await,
            "opcode/justMyCode" => {
                // Step over code in these folders (toolchain headers and
                // libraries) and MinGW's runtime sources.
                let mut globs: Vec<String> = args["skip"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
                    .map(|p| format!("{}/*", p.trim_end_matches(['\\', '/']).replace('\\', "/")))
                    .collect();
                globs.extend(["*/mingw-w64-crt/*".to_string(), "*/libgcc/*".to_string()]);
                for g in &globs {
                    if g.contains(['"', '\n', '\r']) {
                        return Err(format!("unsupported path {g:?}"));
                    }
                    self.repl(&format!("skip -gfi \"{g}\"")).await?;
                }
                // The standard library by name too: the folder rules depend on
                // the paths a compiler records for its headers, which differ
                // between GCC builds (CI's GCC 16.2 stepped into stl_vector.h).
                self.repl(&format!("skip -rfu {STD_FUNCTIONS}")).await?;
                Ok(json!({ "skipped": globs, "functions": STD_FUNCTIONS }))
            }
            "opcode/repl" => {
                let cmd = arg_str("command").ok_or("missing command")?;
                Ok(json!({ "output": self.repl(&cmd).await? }))
            }
            _ => Err(format!("unknown request {command}")),
        }
    }

    async fn line_address(&self, path: &str, line: u64) -> Result<String, String> {
        let p = path.replace('\\', "/").replace('"', "");
        let v = self.py(&format!("line_address(r\"{p}\", {line})")).await?;
        match (v["address"].as_str(), v["error"].as_str()) {
            (Some(a), _) => Ok(a.to_string()),
            (_, Some(e)) => Err(format!("no code at {path}:{line} ({e})")),
            _ => Err(format!("no code at {path}:{line}")),
        }
    }

    /// End the session: terminate the debuggee, then GDB.
    pub async fn shutdown(&self) {
        if self.is_alive()
            && let Ok(rx) = self
                .send("disconnect", json!({ "terminateDebuggee": true }))
                .await
        {
            let _ = tokio::time::timeout(Duration::from_secs(3), rx).await;
        }
        if let Some(mut c) = self.child.lock().await.take() {
            let _ = tokio::time::timeout(Duration::from_secs(2), c.wait()).await;
            let _ = c.kill().await;
        }
    }
}

/// `Ok(body)` for a successful response, else its message.
pub fn response_body(command: &str, resp: Value) -> Result<Value, String> {
    if resp["success"] == true {
        Ok(resp.get("body").cloned().unwrap_or(json!({})))
    } else {
        let detail = resp["body"]["error"]["format"]
            .as_str()
            .or(resp["message"].as_str())
            .unwrap_or("failed");
        Err(format!("{command}: {detail}"))
    }
}

fn snapshot(regs: &Value) -> Snapshot {
    let mut values = BTreeMap::new();
    for g in regs["groups"].as_array().into_iter().flatten() {
        for r in g["registers"].as_array().into_iter().flatten() {
            if let (Some(n), Some(v)) = (r["name"].as_str(), r["value"].as_str()) {
                values.insert(n.to_string(), v.to_string());
            }
        }
    }
    Snapshot {
        pc: regs["pc"].as_str().unwrap_or_default().to_string(),
        values,
    }
}

fn diff(a: &Snapshot, b: &Snapshot) -> Vec<(String, String, String)> {
    b.values
        .iter()
        .filter_map(|(k, v)| match a.values.get(k) {
            Some(old) if old != v => Some((k.clone(), old.clone(), v.clone())),
            _ => None,
        })
        .collect()
}

/// The debug helper's source (for tests and diagnostics).
pub fn helper_source() -> &'static str {
    HELPER
}

pub fn helper_path(work: &Path) -> PathBuf {
    work.join("opcode_gdb.py")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_diff_by_register() {
        let a = snapshot(
            &json!({ "pc": "0x10", "groups": [{ "group": "general", "registers": [
            { "name": "rax", "value": "0x1" }, { "name": "rbx", "value": "0x2" } ] }] }),
        );
        let b = snapshot(
            &json!({ "pc": "0x14", "groups": [{ "group": "general", "registers": [
            { "name": "rax", "value": "0x5" }, { "name": "rbx", "value": "0x2" } ] }] }),
        );
        assert_eq!(
            diff(&a, &b),
            vec![("rax".into(), "0x1".into(), "0x5".into())]
        );
        assert_eq!(b.pc, "0x14");
    }

    #[test]
    fn response_errors_carry_gdb_messages() {
        let ok = response_body("x", json!({ "success": true, "body": { "a": 1 } })).unwrap();
        assert_eq!(ok["a"], 1);
        let e = response_body("next", json!({ "success": false, "message": "notStopped" }))
            .unwrap_err();
        assert_eq!(e, "next: notStopped");
        let e = response_body(
            "evaluate",
            json!({ "success": false, "message": "x",
            "body": { "error": { "format": "No symbol \"y\" in current context." } } }),
        )
        .unwrap_err();
        assert!(e.contains("No symbol"));
    }

    #[test]
    fn helper_is_valid_python_shape() {
        for f in [
            "def registers(",
            "def stack(",
            "def region(",
            "def frame_info(",
            "def line_address(",
        ] {
            assert!(HELPER.contains(f), "{f}");
        }
    }
}
