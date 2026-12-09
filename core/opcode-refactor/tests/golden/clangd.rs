//! A minimal LSP client for clangd, as the IDE's UI uses it for
//! refactorings: code actions, commands, rename, and `workspace/applyEdit`
//! captured instead of applied.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use opcode_lsp_host::{Event, LspProcess, ServerSpec};
use opcode_refactor::paths::path_to_uri;
use serde_json::{Value, json};
use tokio::sync::mpsc;

pub struct Clangd {
    proc: Arc<LspProcess>,
    rx: mpsc::UnboundedReceiver<Event>,
    next: i64,
    pub diagnostics: HashMap<String, Vec<Value>>,
    /// Edits clangd asked the client to apply (answered `applied: false`).
    pub captured: Vec<Value>,
}

const TIMEOUT: Duration = Duration::from_secs(60);

impl Clangd {
    pub async fn start(bin: &Path, root: &Path, extra: &[String]) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let spec = ServerSpec {
            command: bin.join("clangd.exe"),
            args: vec![
                format!("--query-driver={}", bin.join("*").display()),
                "--background-index=false".into(),
                "--log=error".into(),
                format!("--compile-commands-dir={}", root.display()),
            ]
            .into_iter()
            .chain(extra.iter().cloned())
            .collect(),
            cwd: Some(root.to_path_buf()),
            env: vec![],
        };
        let proc = LspProcess::spawn(&spec, move |e| {
            let _ = tx.send(e);
        })
        .expect("start clangd");
        let mut c = Self {
            proc,
            rx,
            next: 1,
            diagnostics: HashMap::new(),
            captured: vec![],
        };
        let caps = json!({
            "workspace": {"applyEdit": true, "workspaceEdit": {"documentChanges": true}},
            "textDocument": {
                "codeAction": {
                    "codeActionLiteralSupport": {"codeActionKind": {"valueSet": [
                        "", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source"
                    ]}}
                },
                "publishDiagnostics": {"codeActionsInline": true},
                "rename": {"prepareSupport": false}
            },
            "general": {"positionEncodings": ["utf-16"]}
        });
        c.request(
            "initialize",
            json!({"processId": std::process::id(), "rootUri": path_to_uri(root), "capabilities": caps}),
        )
        .await
        .expect("initialize");
        c.notify("initialized", json!({})).await;
        c
    }

    pub async fn notify(&self, method: &str, params: Value) {
        let _ = self
            .proc
            .send(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await;
    }

    async fn reply(&self, id: &Value, result: Value) {
        let _ = self
            .proc
            .send(&json!({"jsonrpc": "2.0", "id": id, "result": result}))
            .await;
    }

    async fn next_event(&mut self) -> Value {
        loop {
            match tokio::time::timeout(TIMEOUT, self.rx.recv()).await {
                Ok(Some(Event::Message(m))) => return m,
                Ok(Some(Event::Stderr(_))) => {}
                Ok(Some(Event::Exited(code))) => panic!("clangd exited ({code:?})"),
                Ok(None) => panic!("clangd exited"),
                Err(_) => panic!("clangd did not answer within {TIMEOUT:?}"),
            }
        }
    }

    /// Handle one incoming message that is not the awaited response.
    async fn handle(&mut self, m: Value) {
        let method = m.get("method").and_then(Value::as_str).map(str::to_string);
        match (m.get("id"), method.as_deref()) {
            (Some(id), Some("workspace/applyEdit")) => {
                self.captured.push(m["params"]["edit"].clone());
                self.reply(
                    id,
                    json!({"applied": false, "failureReason": "Opcode shows a preview first"}),
                )
                .await;
            }
            (Some(id), Some("workspace/configuration")) => self.reply(id, json!([])).await,
            (Some(id), Some(_)) => self.reply(id, Value::Null).await,
            (None, Some("textDocument/publishDiagnostics")) => {
                let uri = m["params"]["uri"].as_str().unwrap_or("").to_lowercase();
                let d = m["params"]["diagnostics"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                self.diagnostics.insert(uri, d);
            }
            _ => {}
        }
    }

    pub async fn request(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        let id = self.next;
        self.next += 1;
        self.proc
            .send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await
            .expect("send to clangd");
        loop {
            let m = self.next_event().await;
            if m.get("method").is_none() && m.get("id").and_then(Value::as_i64) == Some(id) {
                return match m.get("error") {
                    Some(e) => Err(e.clone()),
                    None => Ok(m.get("result").cloned().unwrap_or(Value::Null)),
                };
            }
            self.handle(m).await;
        }
    }

    /// Open a document and wait until clangd has built it (its diagnostics
    /// arrive).
    pub async fn open(&mut self, path: &Path, text: &str) -> Vec<Value> {
        let uri = path_to_uri(path);
        let lang = match path.extension().and_then(|e| e.to_str()) {
            Some("c") => "c",
            _ => "cpp",
        };
        self.notify(
            "textDocument/didOpen",
            json!({"textDocument": {"uri": uri, "languageId": lang, "version": 1, "text": text}}),
        )
        .await;
        let key = uri.to_lowercase();
        while !self.diagnostics.contains_key(&key) {
            let m = self.next_event().await;
            self.handle(m).await;
        }
        self.diagnostics[&key].clone()
    }

    pub async fn shutdown(mut self) {
        let _ = self.request("shutdown", Value::Null).await;
        self.notify("exit", Value::Null).await;
        self.proc.kill().await;
    }
}
