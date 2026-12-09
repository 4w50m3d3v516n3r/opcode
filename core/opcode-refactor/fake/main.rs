//! A stand-in for `opcode-refactord` with the same protocol and no LLVM, so
//! the client's supervision is tested on every machine.
//!
//! `initialize` reports `FAKE_LLVM_VERSION` (default 22.1.4);
//! `debug/sleep {ms}` answers after a delay; `debug/crash` exits with 3;
//! `document/check` echoes the overlay paths it was given (after
//! `OPCODE_REFACTORD_CHECK_DELAY_MS`).

use std::io::{BufRead, BufReader, Write};

use serde_json::{Value, json};

fn read(r: &mut impl BufRead) -> Option<Value> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(v) = line.strip_prefix("Content-Length:") {
            len = v.trim().parse().ok();
        }
    }
    let mut buf = vec![0; len?];
    r.read_exact(&mut buf).ok()?;
    serde_json::from_slice(&buf).ok()
}

fn send(msg: &Value) {
    let body = msg.to_string();
    let mut out = std::io::stdout().lock();
    let _ = write!(out, "Content-Length: {}\r\n\r\n{body}", body.len());
    let _ = out.flush();
}

fn main() {
    let mut input = BufReader::new(std::io::stdin().lock());
    while let Some(msg) = read(&mut input) {
        let Some(id) = msg.get("id").cloned() else {
            if msg["method"] == "exit" {
                return;
            }
            continue;
        };
        let params = &msg["params"];
        let result = match msg["method"].as_str().unwrap_or("") {
            "initialize" => Ok(json!({
                "llvmVersion": std::env::var("FAKE_LLVM_VERSION").unwrap_or_else(|_| "22.1.4".into()),
                "name": "refactord-fake",
            })),
            "debug/sleep" => {
                std::thread::sleep(std::time::Duration::from_millis(
                    params["ms"].as_u64().unwrap_or(0),
                ));
                Ok(json!({"slept": params["ms"]}))
            }
            "debug/garbage" => {
                // A frame whose body is not JSON (the engine's bug that sent
                // freed memory), then the process keeps running.
                let mut out = std::io::stdout().lock();
                let _ = out.write_all(b"Content-Length: 4\r\n\r\n\xac\x88{]");
                let _ = out.flush();
                continue;
            }
            "debug/crash" => {
                eprintln!("crashing on request");
                std::process::exit(3);
            }
            "document/check" => {
                // Lets tests kill the engine while a check is running.
                if let Some(ms) = std::env::var("OPCODE_REFACTORD_CHECK_DELAY_MS")
                    .ok()
                    .and_then(|v| v.parse().ok())
                {
                    std::thread::sleep(std::time::Duration::from_millis(ms));
                }
                let overlays: Vec<Value> = params["overlays"]
                    .as_array()
                    .map(|a| a.iter().map(|o| o["path"].clone()).collect())
                    .unwrap_or_default();
                Ok(json!({"diagnostics": [], "overlays": overlays}))
            }
            "shutdown" => Ok(Value::Null),
            m => Err(json!({"code": -32601, "message": format!("unknown method {m}")})),
        };
        send(&match result {
            Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
            Err(e) => json!({"jsonrpc": "2.0", "id": id, "error": e}),
        });
    }
}
