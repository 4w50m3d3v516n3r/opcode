//! An app log for test runs: with `OPCODE_LOG` set to a file, startup steps,
//! the main window's creation and panics are appended to it. Off otherwise.

use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

fn path() -> Option<String> {
    std::env::var("OPCODE_LOG").ok().filter(|p| !p.is_empty())
}

/// Appends one line (seconds since the epoch, then the message).
pub fn log(msg: impl std::fmt::Display) {
    let Some(p) = path() else { return };
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(p)
    {
        let _ = writeln!(f, "[{}.{:03}] {msg}", t.as_secs(), t.subsec_millis());
    }
}

/// Logs panics too (after the default hook prints them).
pub fn install_panic_hook() {
    if path().is_none() {
        return;
    }
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log(format!("panic: {info}"));
        default(info);
    }));
}
