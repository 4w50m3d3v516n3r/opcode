//! Running tool processes with an explicit environment, no console window, a
//! timeout, and captured output.

use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutput {
    pub command: String,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub duration_ms: u64,
    /// The program could not be started at all.
    pub spawn_error: Option<String>,
}

impl RunOutput {
    pub fn ok(&self) -> bool {
        self.code == Some(0) && !self.timed_out && self.spawn_error.is_none()
    }
    pub fn combined(&self) -> String {
        format!(
            "{}\n{}\n{}",
            self.spawn_error.as_deref().unwrap_or(""),
            self.stdout,
            self.stderr
        )
    }
}

/// Quote one argument for display (a copy-pasteable command line).
pub fn display_arg(a: &str) -> String {
    if a.is_empty() || a.contains([' ', '\t', '"']) {
        format!("\"{}\"", a.replace('"', "\\\""))
    } else {
        a.to_string()
    }
}

pub fn display_command(program: &str, args: &[String]) -> String {
    std::iter::once(program)
        .chain(args.iter().map(String::as_str))
        .map(display_arg)
        .collect::<Vec<_>>()
        .join(" ")
}

const MAX_CAPTURE: usize = 64 * 1024;

fn clip(mut s: String) -> String {
    if s.len() > MAX_CAPTURE {
        let mut cut = MAX_CAPTURE;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n… (output truncated)");
    }
    s
}

pub async fn run(
    program: &str,
    args: &[String],
    cwd: Option<&Path>,
    vars: &[(String, Option<String>)],
    timeout: Duration,
) -> RunOutput {
    let started = Instant::now();
    let command = display_command(program, args);
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    for (k, v) in vars {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return RunOutput {
                command,
                code: None,
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                duration_ms: started.elapsed().as_millis() as u64,
                spawn_error: Some(e.to_string()),
            };
        }
    };
    let mut out = child.stdout.take().expect("piped");
    let mut err = child.stderr.take().expect("piped");
    let read_out = tokio::spawn(async move {
        let mut b = Vec::new();
        let _ = out.read_to_end(&mut b).await;
        b
    });
    let read_err = tokio::spawn(async move {
        let mut b = Vec::new();
        let _ = err.read_to_end(&mut b).await;
        b
    });
    let (code, timed_out) = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => (status.code(), false),
        Ok(Err(_)) => (None, false),
        Err(_) => {
            let _ = child.kill().await;
            (None, true)
        }
    };
    let stdout = clip(String::from_utf8_lossy(&read_out.await.unwrap_or_default()).into_owned());
    let stderr = clip(String::from_utf8_lossy(&read_err.await.unwrap_or_default()).into_owned());
    RunOutput {
        command,
        code,
        stdout,
        stderr,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
        spawn_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn captures_output_exit_code_and_timeout() {
        let ok = run(
            "cmd",
            &["/c".into(), "echo hi& echo err 1>&2& exit /b 3".into()],
            None,
            &[],
            Duration::from_secs(10),
        )
        .await;
        assert_eq!(ok.code, Some(3));
        assert!(ok.stdout.contains("hi"));
        assert!(ok.stderr.contains("err"));
        let slow = run(
            "cmd",
            &["/c".into(), "ping -n 6 127.0.0.1 >nul".into()],
            None,
            &[],
            Duration::from_millis(300),
        )
        .await;
        assert!(slow.timed_out);
        let missing = run(
            "definitely-not-a-program-xyz",
            &[],
            None,
            &[],
            Duration::from_secs(5),
        )
        .await;
        assert!(missing.spawn_error.is_some() && !missing.ok());
    }

    #[tokio::test]
    async fn applies_and_removes_variables() {
        let vars = vec![
            ("OPCODE_PROBE_VAR".into(), Some("42".into())),
            ("PATHEXT".into(), None),
        ];
        let r = run(
            "cmd",
            &["/c".into(), "echo %OPCODE_PROBE_VAR%".into()],
            None,
            &vars,
            Duration::from_secs(10),
        )
        .await;
        assert!(r.stdout.contains("42"));
    }

    #[test]
    fn displays_copy_pasteable_commands() {
        assert_eq!(
            display_command(r"C:\Program Files\x.exe", &["-o".into(), "a b".into()]),
            r#""C:\Program Files\x.exe" -o "a b""#
        );
    }
}
