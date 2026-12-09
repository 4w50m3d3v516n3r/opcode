//! The `opcode-refactord` client (ADR-015 §4, §7): JSON-RPC requests over the
//! language-server framing, started on first use, restarted with backoff
//! after an exit, disabled after repeated crashes until the user restarts it.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use opcode_lsp_host::{Event, LspProcess, ServerSpec};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::oneshot;

/// The LLVM major version the sidecar must be built with (ADR-016).
pub const LLVM_MAJOR: u32 = {
    let s = include_str!("../../opcode-refactord/llvm-version.txt").as_bytes();
    let mut i = 0;
    let mut n = 0u32;
    while i < s.len() && s[i].is_ascii_digit() {
        n = n * 10 + (s[i] - b'0') as u32;
        i += 1;
    }
    n
};

#[derive(Debug, Clone)]
pub struct EngineConfig {
    pub spec: ServerSpec,
    /// Delays before restart number 1, 2, 3… (the last one repeats).
    pub backoff: Vec<Duration>,
    /// More exits than `max_exits` within `window` disable the engine.
    pub window: Duration,
    pub max_exits: usize,
    pub expected_major: u32,
    pub init_timeout: Duration,
}

impl EngineConfig {
    pub fn new(exe: PathBuf) -> Self {
        Self {
            spec: ServerSpec {
                command: exe,
                args: vec![],
                cwd: None,
                env: vec![],
            },
            backoff: vec![
                Duration::from_secs(1),
                Duration::from_secs(2),
                Duration::from_secs(4),
            ],
            window: Duration::from_secs(60),
            max_exits: 3,
            expected_major: LLVM_MAJOR,
            init_timeout: Duration::from_secs(20),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum EngineError {
    /// The executable could not be started.
    Unavailable {
        message: String,
    },
    /// The engine exited while the request was running.
    Stopped,
    /// It exited too often; the user has to restart it.
    Disabled,
    /// Built against another LLVM version.
    Version {
        found: String,
        expected: u32,
    },
    /// The engine answered with an error.
    Rpc {
        rpc_code: i64,
        message: String,
    },
    Timeout,
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable { message } => {
                write!(f, "the refactoring engine could not start: {message}")
            }
            Self::Stopped => write!(f, "the refactoring engine stopped"),
            Self::Disabled => write!(
                f,
                "the refactoring engine stopped repeatedly and is off until you restart it"
            ),
            Self::Version { found, expected } => {
                write!(
                    f,
                    "the refactoring engine was built with LLVM {found}, expected LLVM {expected}"
                )
            }
            Self::Rpc { message, .. } => write!(f, "refactoring engine: {message}"),
            Self::Timeout => write!(f, "the refactoring engine did not answer in time"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub running: bool,
    pub disabled: bool,
    /// How often the process was started.
    pub starts: u64,
    pub llvm_version: Option<String>,
}

type Reply = Result<Value, EngineError>;

struct Running {
    proc: Arc<LspProcess>,
    generation: u64,
}

#[derive(Default)]
struct Shared {
    running: Option<Running>,
    generation: u64,
    exits: VecDeque<Instant>,
    disabled: bool,
    llvm_version: Option<String>,
    pending: HashMap<i64, (u64, oneshot::Sender<Reply>)>,
    stderr: VecDeque<String>,
}

pub struct Engine {
    cfg: EngineConfig,
    shared: Arc<Mutex<Shared>>,
    start: tokio::sync::Mutex<()>,
    next_id: AtomicI64,
}

/// Fails a pending request's waiter when it is dropped (the caller gave up)
/// and tells the engine to stop working on it.
struct PendingGuard<'a> {
    engine: &'a Engine,
    id: i64,
    proc: Arc<LspProcess>,
    armed: bool,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        self.engine.lock().pending.remove(&self.id);
        let (proc, id) = (self.proc.clone(), self.id);
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                let _ = proc
                    .send(&json!({"jsonrpc": "2.0", "method": "$/cancelRequest", "params": {"id": id}}))
                    .await;
            });
        }
    }
}

impl Engine {
    pub fn new(cfg: EngineConfig) -> Self {
        Self {
            cfg,
            shared: Arc::default(),
            start: tokio::sync::Mutex::new(()),
            next_id: AtomicI64::new(1),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn status(&self) -> EngineStatus {
        let s = self.lock();
        EngineStatus {
            running: s.running.is_some(),
            disabled: s.disabled,
            starts: s.generation,
            llvm_version: s.llvm_version.clone(),
        }
    }

    /// The last lines the engine wrote to stderr, for the log.
    pub fn stderr_tail(&self) -> Vec<String> {
        self.lock().stderr.iter().cloned().collect()
    }

    /// Send a request, starting the engine if needed. Dropping the future
    /// cancels the request.
    pub async fn request(&self, method: &str, params: Value) -> Reply {
        let (proc, generation) = self.ensure_running().await?;
        self.call(&proc, generation, method, params, None).await
    }

    async fn call(
        &self,
        proc: &Arc<LspProcess>,
        generation: u64,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Reply {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.lock().pending.insert(id, (generation, tx));
        let mut guard = PendingGuard {
            engine: self,
            id,
            proc: proc.clone(),
            armed: true,
        };
        let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        if proc.send(&msg).await.is_err() {
            guard.armed = false;
            self.lock().pending.remove(&id);
            return Err(EngineError::Stopped);
        }
        let reply = match timeout {
            Some(t) => match tokio::time::timeout(t, rx).await {
                Ok(r) => r,
                Err(_) => return Err(EngineError::Timeout),
            },
            None => rx.await,
        };
        guard.armed = false;
        reply.unwrap_or(Err(EngineError::Stopped))
    }

    async fn ensure_running(&self) -> Result<(Arc<LspProcess>, u64), EngineError> {
        let _one_start = self.start.lock().await;
        let wait = {
            let mut s = self.lock();
            if let Some(r) = &s.running {
                return Ok((r.proc.clone(), r.generation));
            }
            if s.disabled {
                return Err(EngineError::Disabled);
            }
            let now = Instant::now();
            let window = self.cfg.window;
            s.exits.retain(|t| now.duration_since(*t) < window);
            let recent = s.exits.len();
            if recent >= self.cfg.max_exits {
                s.disabled = true;
                return Err(EngineError::Disabled);
            }
            match (recent, s.exits.back()) {
                (0, _) | (_, None) => Duration::ZERO,
                (n, Some(last)) => {
                    let delay =
                        self.cfg.backoff[(n - 1).min(self.cfg.backoff.len().saturating_sub(1))];
                    delay.saturating_sub(now.duration_since(*last))
                }
            }
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }

        let generation = {
            let mut s = self.lock();
            s.generation += 1;
            s.generation
        };
        let shared = self.shared.clone();
        let proc = LspProcess::spawn(&self.cfg.spec, move |ev| on_event(&shared, generation, ev))
            .map_err(|e| EngineError::Unavailable {
            message: e.to_string(),
        })?;
        self.lock().running = Some(Running {
            proc: proc.clone(),
            generation,
        });

        let init = self
            .call(
                &proc,
                generation,
                "initialize",
                json!({"processId": std::process::id(), "expectedLlvmMajor": self.cfg.expected_major}),
                Some(self.cfg.init_timeout),
            )
            .await;
        let version = match init {
            Ok(v) => v["llvmVersion"].as_str().unwrap_or("").to_string(),
            Err(e) => {
                proc.kill().await;
                return Err(e);
            }
        };
        let major: Option<u32> = version.split('.').next().and_then(|m| m.parse().ok());
        if major != Some(self.cfg.expected_major) {
            proc.kill().await;
            let mut s = self.lock();
            s.disabled = true;
            return Err(EngineError::Version {
                found: version,
                expected: self.cfg.expected_major,
            });
        }
        self.lock().llvm_version = Some(version);
        Ok((proc, generation))
    }

    /// Stop the process (it restarts on the next request, with backoff).
    pub async fn kill(&self) {
        let proc = self.lock().running.as_ref().map(|r| r.proc.clone());
        if let Some(p) = proc {
            p.kill().await;
        }
    }

    /// The user's "Restart Refactoring Engine": forget past crashes, stop the
    /// current process; the next request starts a fresh one.
    pub async fn restart(&self) {
        let proc = {
            let mut s = self.lock();
            s.disabled = false;
            s.exits.clear();
            s.running.take().map(|r| r.proc)
        };
        if let Some(p) = proc {
            p.kill().await;
        }
    }

    /// Ask the engine to exit (on window close).
    pub async fn shutdown(&self) {
        let running = self
            .lock()
            .running
            .as_ref()
            .map(|r| (r.proc.clone(), r.generation));
        if let Some((p, g)) = running {
            let _ = self
                .call(&p, g, "shutdown", Value::Null, Some(Duration::from_secs(2)))
                .await;
            let _ = p.send(&json!({"jsonrpc": "2.0", "method": "exit"})).await;
            self.lock().running = None;
        }
    }
}

fn on_event(shared: &Arc<Mutex<Shared>>, generation: u64, ev: Event) {
    let mut s = shared.lock().unwrap_or_else(|e| e.into_inner());
    match ev {
        Event::Message(msg) => {
            let Some(id) = msg.get("id").and_then(Value::as_i64) else {
                return; // notifications: none at R0
            };
            if let Some((_, tx)) = s.pending.remove(&id) {
                let reply = match msg.get("error") {
                    Some(e) => Err(EngineError::Rpc {
                        rpc_code: e["code"].as_i64().unwrap_or(0),
                        message: e["message"].as_str().unwrap_or("error").to_string(),
                    }),
                    None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = tx.send(reply);
            }
        }
        Event::Stderr(line) => {
            if s.stderr.len() >= 200 {
                s.stderr.pop_front();
            }
            s.stderr.push_back(line);
        }
        Event::Exited(_) => {
            if s.running
                .as_ref()
                .is_some_and(|r| r.generation == generation)
            {
                s.running = None;
                s.exits.push_back(Instant::now());
            }
            let ids: Vec<i64> = s
                .pending
                .iter()
                .filter(|(_, (g, _))| *g == generation)
                .map(|(id, _)| *id)
                .collect();
            for id in ids {
                if let Some((_, tx)) = s.pending.remove(&id) {
                    let _ = tx.send(Err(EngineError::Stopped));
                }
            }
        }
    }
}
