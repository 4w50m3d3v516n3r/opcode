//! Validation probes: real compile/link/run/debug in a scratch folder.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncWriteExt, BufReader};

use crate::env::Environment;
use crate::model::{Fix, ProbeDef};
use crate::proc::{self, RunOutput};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ProbeStatus {
    Passed,
    Failed,
    Skipped { reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub id: String,
    pub title: String,
    #[serde(flatten)]
    pub status: ProbeStatus,
    #[serde(skip_deserializing)]
    pub steps: Vec<RunOutput>,
    /// Plain-language explanation of a failure.
    pub hint: Option<String>,
    pub fix: Option<Fix>,
    pub duration_ms: u64,
}

/// What probes may use: tool id → executable, plus the environment.
pub struct ProbeContext<'a> {
    pub env: &'a Environment,
    pub tools: &'a BTreeMap<String, PathBuf>,
    pub skipped: &'a [String],
    pub work: &'a Path,
}

impl ProbeContext<'_> {
    fn vars(&self) -> Vec<(String, Option<String>)> {
        let extra: Vec<PathBuf> = self
            .tools
            .values()
            .filter_map(|p| p.parent().map(Path::to_path_buf))
            .collect();
        self.env.variables(&extra)
    }

    fn substitute(&self, s: &str, dir: &Path) -> Result<String, String> {
        let mut out = s.replace("${dir}", &dir.to_string_lossy());
        while let Some(start) = out.find("${tool:") {
            let end = out[start..]
                .find('}')
                .ok_or_else(|| format!("unterminated variable in '{s}'"))?
                + start;
            let id = &out[start + 7..end];
            let path = self
                .tools
                .get(id)
                .ok_or_else(|| format!("tool '{id}' is not available"))?;
            out.replace_range(start..=end, &path.to_string_lossy());
        }
        Ok(out)
    }
}

fn result(
    def: &ProbeDef,
    status: ProbeStatus,
    steps: Vec<RunOutput>,
    started: Instant,
) -> ProbeResult {
    ProbeResult {
        id: def.id.clone(),
        title: def.title.clone(),
        status,
        steps,
        hint: None,
        fix: None,
        duration_ms: started.elapsed().as_millis() as u64,
    }
}

pub async fn run_probe(def: &ProbeDef, ctx: &ProbeContext<'_>) -> ProbeResult {
    let started = Instant::now();
    if let Some(t) = def.requires.iter().find(|t| ctx.skipped.contains(t)) {
        return result(
            def,
            ProbeStatus::Skipped {
                reason: format!("{t} was skipped"),
            },
            vec![],
            started,
        );
    }
    if let Some(t) = def.requires.iter().find(|t| !ctx.tools.contains_key(*t)) {
        let mut r = result(def, ProbeStatus::Failed, vec![], started);
        r.hint = Some(format!("{t} is not installed or was not found."));
        r.fix = Some(Fix::InstallTools {
            tools: vec![t.clone()],
        });
        return r;
    }
    let dir = ctx.work.join(&def.id);
    let _ = std::fs::remove_dir_all(&dir);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        let mut r = result(def, ProbeStatus::Failed, vec![], started);
        r.hint = Some(format!(
            "cannot create the probe folder {}: {e}",
            dir.display()
        ));
        return r;
    }
    for (name, text) in &def.files {
        let p = dir.join(name);
        if let Some(parent) = p.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Err(e) = std::fs::write(&p, text) {
            let mut r = result(def, ProbeStatus::Failed, vec![], started);
            r.hint = Some(format!("cannot write {}: {e}", p.display()));
            return r;
        }
    }
    if def.builtin.as_deref() == Some("dap-handshake") {
        return dap_handshake(def, ctx, started).await;
    }

    let vars = ctx.vars();
    let mut steps = Vec::new();
    for step in &def.steps {
        let args: Result<Vec<String>, String> =
            step.run.iter().map(|a| ctx.substitute(a, &dir)).collect();
        let args = match args {
            Ok(a) => a,
            Err(e) => {
                let mut r = result(def, ProbeStatus::Failed, steps, started);
                r.hint = Some(e);
                return r;
            }
        };
        let Some((program, rest)) = args.split_first() else {
            continue;
        };
        // Relative programs (the probe's own output) resolve in the probe folder.
        let program = if program.starts_with("./") || program.starts_with(".\\") {
            dir.join(&program[2..]).to_string_lossy().into_owned()
        } else {
            program.clone()
        };
        let out = proc::run(
            &program,
            rest,
            Some(&dir),
            &vars,
            Duration::from_secs(step.timeout_secs),
        )
        .await;
        let expected_missing = step
            .expect_stdout
            .as_deref()
            .is_some_and(|e| !out.stdout.contains(e));
        let failed = !out.ok() || expected_missing;
        steps.push(out);
        if failed {
            let last = steps.last().expect("just pushed");
            let mut r = result(def, ProbeStatus::Failed, steps.clone(), started);
            let text = last.combined();
            if let Some(h) = def
                .hints
                .iter()
                .find(|h| regex::Regex::new(&h.pattern).is_ok_and(|re| re.is_match(&text)))
            {
                r.hint = Some(h.message.clone());
                r.fix = h.fix.clone();
            } else if last.spawn_error.is_some() {
                r.hint = Some(format!("Could not start `{}`.", last.command));
            } else if last.timed_out {
                r.hint = Some("The step did not finish in time (an antivirus scan of new executables can cause this; try again).".into());
            } else if expected_missing {
                r.hint = Some(format!(
                    "The program ran but did not print \"{}\".",
                    step.expect_stdout.as_deref().unwrap_or("")
                ));
            }
            return r;
        }
    }
    result(def, ProbeStatus::Passed, steps, started)
}

/// Start `gdb -i dap`, send `initialize`, expect success, disconnect.
async fn dap_handshake(def: &ProbeDef, ctx: &ProbeContext<'_>, started: Instant) -> ProbeResult {
    let gdb = ctx.tools.get("gdb").cloned().unwrap_or_default();
    let command = proc::display_command(&gdb.to_string_lossy(), &["-i".into(), "dap".into()]);
    let mut out = RunOutput {
        command,
        code: None,
        stdout: String::new(),
        stderr: String::new(),
        timed_out: false,
        duration_ms: 0,
        spawn_error: None,
    };
    let fail = |mut out: RunOutput, msg: String| {
        out.duration_ms = started.elapsed().as_millis() as u64;
        let mut r = result(def, ProbeStatus::Failed, vec![out], started);
        r.hint = Some(msg);
        r.fix = Some(Fix::InstallTools {
            tools: vec!["gdb".into()],
        });
        r
    };
    let mut cmd = tokio::process::Command::new(&gdb);
    cmd.args(["-i", "dap"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in ctx.vars() {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            out.spawn_error = Some(e.to_string());
            return fail(out, format!("Could not start GDB in DAP mode: {e}"));
        }
    };
    let mut stdin = child.stdin.take().expect("piped");
    let mut reader = BufReader::new(child.stdout.take().expect("piped"));
    let init = json!({"seq": 1, "type": "request", "command": "initialize",
        "arguments": {"adapterID": "opcode", "clientID": "opcode-setup", "linesStartAt1": true, "columnsStartAt1": true, "pathFormat": "path"}});
    if let Err(e) = stdin.write_all(&opcode_lsp_host::frame(&init)).await {
        return fail(out, format!("GDB closed its input: {e}"));
    }
    let wait = async {
        loop {
            match opcode_lsp_host::read_message(&mut reader).await {
                Ok(Some(m)) if m["type"] == "response" && m["request_seq"] == 1 => return Ok(m),
                Ok(Some(_)) => continue, // events (output, initialized) may come first
                Ok(None) => return Err("GDB exited without answering".to_string()),
                Err(e) => return Err(format!("not a DAP response: {e}")),
            }
        }
    };
    let reply = tokio::time::timeout(Duration::from_secs(20), wait).await;
    let disconnect = json!({"seq": 2, "type": "request", "command": "disconnect", "arguments": {}});
    let _ = stdin.write_all(&opcode_lsp_host::frame(&disconnect)).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), child.wait()).await;
    let _ = child.kill().await;
    match reply {
        Ok(Ok(m)) if m["success"] == true => {
            out.stdout = format!(
                "initialize → success; supportsDisassembleRequest={}",
                m["body"]["supportsDisassembleRequest"]
            );
            out.code = Some(0);
            out.duration_ms = started.elapsed().as_millis() as u64;
            result(def, ProbeStatus::Passed, vec![out], started)
        }
        Ok(Ok(m)) => {
            out.stdout = m.to_string();
            fail(out, "GDB answered `initialize` with an error. DAP mode needs GDB 14 or newer built with Python.".into())
        }
        Ok(Err(e)) => fail(
            out,
            format!("{e}. DAP mode needs GDB 14 or newer built with Python."),
        ),
        Err(_) => {
            out.timed_out = true;
            fail(out, "GDB did not answer `initialize` within 20 s.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::Subsystem;

    fn ctx_parts() -> (Environment, BTreeMap<String, PathBuf>, PathBuf) {
        let env = Environment::msys2(Path::new(r"C:\nonexistent-msys"), Subsystem::Ucrt64);
        let mut tools = BTreeMap::new();
        tools.insert(
            "cmd".to_string(),
            PathBuf::from(r"C:\Windows\System32\cmd.exe"),
        );
        let work = std::env::temp_dir().join(format!("opcode-probe-{}", std::process::id()));
        (env, tools, work)
    }

    fn probe(v: serde_json::Value) -> ProbeDef {
        serde_json::from_value(v).unwrap()
    }

    #[tokio::test]
    async fn passes_with_expected_output_and_substitutes_variables() {
        let (env, tools, work) = ctx_parts();
        let ctx = ProbeContext {
            env: &env,
            tools: &tools,
            skipped: &[],
            work: &work,
        };
        let p = probe(json!({"id": "echo", "title": "echo", "requires": ["cmd"],
            "files": {"in.txt": "hello-probe"},
            "steps": [{"run": ["${tool:cmd}", "/c", "type", "${dir}\\in.txt"], "expectStdout": "hello-probe"}]}));
        let r = run_probe(&p, &ctx).await;
        assert_eq!(r.status, ProbeStatus::Passed, "{r:?}");
        assert!(r.steps[0].command.contains("in.txt"));
    }

    #[tokio::test]
    async fn failure_carries_command_output_hint_and_fix() {
        let (env, tools, work) = ctx_parts();
        let ctx = ProbeContext {
            env: &env,
            tools: &tools,
            skipped: &[],
            work: &work,
        };
        let p = probe(json!({"id": "fail", "title": "fail", "requires": ["cmd"],
            "steps": [{"run": ["${tool:cmd}", "/c", "echo cannot find -lfoo 1>&2 & exit /b 1"]}],
            "hints": [{"pattern": "cannot find -l", "message": "A library is missing.", "fix": {"kind": "installTools", "tools": ["cmd"]}}]}));
        let r = run_probe(&p, &ctx).await;
        assert_eq!(r.status, ProbeStatus::Failed);
        assert_eq!(r.steps[0].code, Some(1));
        assert!(r.steps[0].stderr.contains("cannot find -lfoo"));
        assert_eq!(r.hint.as_deref(), Some("A library is missing."));
        assert_eq!(
            r.fix,
            Some(Fix::InstallTools {
                tools: vec!["cmd".into()]
            })
        );
    }

    #[tokio::test]
    async fn missing_tool_fails_with_install_fix_and_skipped_tool_skips() {
        let (env, tools, work) = ctx_parts();
        let p = probe(json!({"id": "n", "title": "nasm", "requires": ["nasm"], "steps": []}));
        let ctx = ProbeContext {
            env: &env,
            tools: &tools,
            skipped: &[],
            work: &work,
        };
        let r = run_probe(&p, &ctx).await;
        assert_eq!(r.status, ProbeStatus::Failed);
        assert_eq!(
            r.fix,
            Some(Fix::InstallTools {
                tools: vec!["nasm".into()]
            })
        );
        let skipped = vec!["nasm".to_string()];
        let ctx = ProbeContext {
            env: &env,
            tools: &tools,
            skipped: &skipped,
            work: &work,
        };
        assert!(matches!(
            run_probe(&p, &ctx).await.status,
            ProbeStatus::Skipped { .. }
        ));
    }
}
