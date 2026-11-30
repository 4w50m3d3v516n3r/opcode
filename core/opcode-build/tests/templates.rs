//! M3 acceptance: every bundled template builds and runs, for each of its
//! architectures and parameter variants, exactly as the IDE does it
//! (template → generated presets + toolchain file → cmake configure → build →
//! run profiles in the toolchain environment). GUI programs must show a window
//! and close cleanly.
//!
//! Ignored by default (needs the MSYS2 toolchains and template packages):
//!   cargo test -p opcode-build --test templates -- --ignored --nocapture
//! `OPCODE_TEST_TEMPLATES=id1,id2` limits the run; `OPCODE_TEST_ARCH=x64`
//! limits the architectures.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use opcode_build::cmake::{self, ConfigureOptions};
use opcode_build::project::{self, PROJECT_FILE, ProjectFile, RunProfile};
use opcode_build::runner::{CancelToken, Step, run_step};
use opcode_build::template::{self, TemplateDef};
use opcode_toolchain::detect::{self, Hints};
use opcode_toolchain::model::ToolchainDef;
use opcode_toolchain::probe::{ProbeResult, ProbeStatus};
use opcode_toolchain::store::{self, Preferences, ToolchainConfig};
use serde_json::{Map, Value, json};

const NAME: &str = "demo-app";

fn plugins() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins")
}

fn manifests() -> Vec<(PathBuf, Value)> {
    std::fs::read_dir(plugins())
        .unwrap()
        .flatten()
        .filter_map(|e| {
            let text = std::fs::read_to_string(e.path().join("plugin.json")).ok()?;
            Some((e.path(), serde_json::from_str(&text).unwrap()))
        })
        .collect()
}

fn toolchain_defs() -> Vec<ToolchainDef> {
    manifests()
        .into_iter()
        .filter_map(|(_, m)| m["contributes"].get("toolchains").cloned())
        .flat_map(|v| serde_json::from_value::<Vec<ToolchainDef>>(v).unwrap())
        .collect()
}

fn templates() -> Vec<TemplateDef> {
    let mut out = Vec::new();
    for (dir, m) in manifests() {
        if let Some(v) = m["contributes"].get("templates") {
            for t in serde_json::from_value::<Vec<TemplateDef>>(v.clone()).unwrap() {
                out.push(TemplateDef {
                    plugin_dir: dir.clone(),
                    ..t
                });
            }
        }
    }
    out
}

/// One validated-like configuration per architecture from the real machine.
async fn configs(defs: &[ToolchainDef]) -> BTreeMap<String, ToolchainConfig> {
    let hints = Hints {
        include_x86: true,
        search_defaults: true,
        ..Default::default()
    };
    let mut out = BTreeMap::new();
    for r in detect::detect(defs, &hints).await {
        if r.environment.msys2_root().is_none() || r.missing_required > 0 {
            continue;
        }
        let arch = r.environment.arch().to_string();
        let ok = ProbeResult {
            id: "acceptance".into(),
            title: "acceptance".into(),
            status: ProbeStatus::Passed,
            steps: vec![],
            hint: None,
            fix: None,
            duration_ms: 0,
        };
        out.entry(arch)
            .or_insert_with(|| store::build_config(&r, &[ok], &[], Preferences::default(), 0));
    }
    out
}

/// Parameter variants: defaults, then each other enum option on its own.
fn variants(t: &TemplateDef) -> Vec<Map<String, Value>> {
    let mut v = vec![Map::new()];
    for p in &t.parameters {
        if p.kind == "enum" {
            for o in &p.options {
                if json!(o.value) != p.default {
                    let mut m = Map::new();
                    m.insert(p.id.clone(), json!(o.value));
                    v.push(m);
                }
            }
        }
    }
    v
}

enum Expect {
    Stdout(&'static str),
    /// A GUI program: at least this many top-level windows, then a clean exit.
    Windows(u32),
    /// Interactive (runs until stopped); another profile covers the template.
    Skip,
}

fn expectation(template: &str, profile: &str) -> Expect {
    use Expect::*;
    match (template, profile) {
        ("console-c" | "console-cpp", _) => Stdout("Hello from demo-app!"),
        ("win32-gui-c" | "win32-gui-cpp" | "direct3d11" | "sdl2-imgui", _) => Windows(1),
        ("nasm-x64-gui" | "gas-x64-gui", _) => Windows(2), // message box, then the window
        ("windows-service", "Run in console") => Skip,
        ("windows-service", _) => Stdout("working (tick 1)"),
        ("dll", _) => Stdout("demo-app 1.0: 2 + 3 = 5"),
        ("static-lib-tests", _) => Stdout("passed"),
        ("com-server", _) => Stdout("Hello, COM!"),
        ("asio-echo", "Server") => Stdout(""),
        ("asio-echo", _) => Stdout("echo: demo-app"),
        ("modern-cli", _) => Stdout("Hello, Opcode!"),
        ("mixed-cpp-asm", "Demo") => Stdout("map_sum_nasm(1..10, square) = 385"),
        ("mixed-cpp-asm", _) => Stdout("all tests passed"),
        ("inline-asm-playground", _) => Stdout("rotate_left(0x80000001, 4)       = 0x00000018"),
        ("simd-lab", _) => Stdout("correctness: ok"),
        _ => Stdout("sum(1..10) = 55"),
    }
}

struct Ctx<'a> {
    cfg: &'a ToolchainConfig,
    vars: Vec<(String, Option<String>)>,
    defs: &'a [ToolchainDef],
}

async fn run(step: &Step, vars: &[(String, Option<String>)], secs: u64) -> (bool, String) {
    let mut out = String::new();
    let cancel = CancelToken::default();
    let c2 = cancel.clone();
    let timer = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(secs)).await;
        c2.cancel();
    });
    let o = run_step(step, vars, &cancel, |_, l| {
        out.push_str(l);
        out.push('\n');
    })
    .await;
    timer.abort();
    if o.cancelled {
        out.push_str(&format!("[timed out after {secs} s]\n"));
    }
    if let Some(e) = &o.spawn_error {
        out.push_str(e);
    }
    (o.ok(), out)
}

const GUI_CHECK: &str = r#"
param([string]$Exe, [int]$Want)
$p = Start-Process -FilePath $Exe -PassThru
$deadline = (Get-Date).AddSeconds(30)
$seen = 0
while (-not $p.HasExited -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 400
    $p.Refresh()
    if ($p.MainWindowHandle -ne 0) {
        $seen++
        Write-Output ("window " + $seen + ": " + $p.MainWindowTitle)
        Start-Sleep -Milliseconds 600
        [void]$p.CloseMainWindow()
        Start-Sleep -Milliseconds 600
    }
}
if (-not $p.HasExited) { $p.Kill(); Write-Output 'did not exit'; exit 2 }
Write-Output ("exit " + $p.ExitCode)
if ($seen -lt $Want) { Write-Output ("expected " + $Want + " windows"); exit 3 }
exit $p.ExitCode
"#;

/// Build and run one variant; returns a failure description.
async fn check(
    ctx: &Ctx<'_>,
    t: &TemplateDef,
    arch: &str,
    values: &Map<String, Value>,
    base: &Path,
) -> Result<String, String> {
    let label: String = values
        .values()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect::<Vec<_>>()
        .join("-");
    let dest = base
        .join(format!(
            "{}-{arch}{}{label}",
            t.id,
            if label.is_empty() { "" } else { "-" }
        ))
        .join(NAME);
    let _ = std::fs::remove_dir_all(dest.parent().unwrap());
    template::create(t, &dest, NAME, values).map_err(|e| format!("create: {e}"))?;

    let config = "Debug";
    let build = project::build_dir(&dest, arch, config);
    let tc_file = base.join(format!("toolchain-{arch}.cmake"));
    std::fs::write(&tc_file, cmake::toolchain_file(ctx.defs, ctx.cfg)).unwrap();
    cmake::write_file_api_query(&build).unwrap();
    let cmake_exe = ctx.cfg.tools.get("cmake").expect("cmake").path.clone();
    let preset = project::preset_name(arch, config);
    let configure = Step {
        title: "configure".into(),
        program: cmake_exe.clone(),
        args: cmake::configure_args(&ConfigureOptions {
            root: &dest,
            build_dir: &build,
            config,
            toolchain_file: &tc_file,
            preset: Some(&preset),
            fresh: false,
        }),
        cwd: dest.clone(),
    };
    let (ok, out) = run(&configure, &ctx.vars, 300).await;
    if !ok {
        return Err(format!("configure failed:\n{}", tail(&out)));
    }
    let build_step = Step {
        title: "build".into(),
        program: cmake_exe,
        args: cmake::build_args(&build, &[], false),
        cwd: dest.clone(),
    };
    let (ok, out) = run(&build_step, &ctx.vars, 900).await;
    if !ok {
        return Err(format!("build failed:\n{}", tail(&out)));
    }
    let targets = cmake::read_codemodel(&build, &dest).map_err(|e| format!("codemodel: {e}"))?;
    let outputs: BTreeMap<String, PathBuf> = targets
        .iter()
        .filter_map(|t| t.output().map(|o| (t.name.clone(), o.clone())))
        .collect();
    let pf: ProjectFile =
        serde_json::from_str(&std::fs::read_to_string(dest.join(PROJECT_FILE)).unwrap()).unwrap();
    let exes: Vec<String> = targets
        .iter()
        .filter(|t| t.is_executable())
        .map(|t| t.name.clone())
        .collect();
    let profiles = project::run_profiles(&pf, arch, &exes);
    if profiles.is_empty() {
        return Err("no run profile".into());
    }
    let program = |p: &RunProfile| -> Result<PathBuf, String> {
        let target = p.target.as_ref().ok_or("profile without target")?;
        outputs
            .get(target)
            .cloned()
            .ok_or_else(|| format!("no output for target {target}"))
    };
    let mut report = String::new();
    for p in &profiles {
        if p.before.is_none()
            && profiles
                .iter()
                .any(|q| q.before.as_deref() == Some(&p.name))
        {
            continue; // started by its dependent profile
        }
        let exe = program(p)?;
        let mut server = None;
        if let Some(before) = &p.before {
            let b = profiles
                .iter()
                .find(|q| &q.name == before)
                .ok_or("missing before profile")?;
            let mut cmd = tokio::process::Command::new(program(b)?);
            cmd.args(&b.args).current_dir(&dest).kill_on_drop(true);
            for (k, v) in &ctx.vars {
                match v {
                    Some(v) => cmd.env(k, v),
                    None => cmd.env_remove(k),
                };
            }
            server = Some(cmd.spawn().map_err(|e| format!("start {before}: {e}"))?);
        }
        let (ok, out) = match expectation(&t.id, &p.name) {
            Expect::Windows(n) => {
                let script = base.join("gui-check.ps1");
                std::fs::write(&script, GUI_CHECK).unwrap();
                let step = Step {
                    title: "gui".into(),
                    program: "powershell.exe".into(),
                    args: vec![
                        "-NoProfile".into(),
                        "-ExecutionPolicy".into(),
                        "Bypass".into(),
                        "-File".into(),
                        script.display().to_string(),
                        "-Exe".into(),
                        exe.display().to_string(),
                        "-Want".into(),
                        n.to_string(),
                    ],
                    cwd: dest.clone(),
                };
                run(&step, &ctx.vars, 60).await
            }
            Expect::Skip => continue,
            Expect::Stdout(want) => {
                let step = Step {
                    title: "run".into(),
                    program: exe.clone(),
                    args: p.args.clone(),
                    cwd: dest.clone(),
                };
                let (ok, out) = run(&step, &ctx.vars, 60).await;
                (ok && out.to_lowercase().contains(&want.to_lowercase()), out)
            }
        };
        drop(server);
        if !ok {
            return Err(format!("run '{}' failed:\n{}", p.name, tail(&out)));
        }
        report.push_str(&format!(
            "    [{}] {}\n",
            p.name,
            out.lines().find(|l| !l.trim().is_empty()).unwrap_or("")
        ));
    }
    Ok(report)
}

fn tail(s: &str) -> String {
    let lines: Vec<&str> = s.lines().collect();
    lines[lines.len().saturating_sub(40)..].join("\n")
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn every_template_builds_and_runs() {
    let defs = toolchain_defs();
    let configs = configs(&defs).await;
    assert!(
        configs.contains_key("x64"),
        "no complete x64 MSYS2 toolchain found"
    );
    let only: Option<Vec<String>> = std::env::var("OPCODE_TEST_TEMPLATES")
        .ok()
        .map(|s| s.split(',').map(|x| x.trim().to_string()).collect());
    let only_arch = std::env::var("OPCODE_TEST_ARCH").ok();
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/template-acceptance");
    std::fs::create_dir_all(&base).unwrap();
    let mut failures = Vec::new();
    let mut passed = 0;
    for t in templates().iter().filter(|t| !t.optional) {
        if only.as_ref().is_some_and(|o| !o.contains(&t.id)) {
            continue;
        }
        for arch in &t.architectures {
            if only_arch.as_ref().is_some_and(|a| a != arch) {
                continue;
            }
            let Some(cfg) = configs.get(arch) else {
                failures.push(format!("{} {arch}: no {arch} toolchain", t.id));
                continue;
            };
            let ctx = Ctx {
                cfg,
                vars: cfg.environment.variables(&cfg.extra_dirs()),
                defs: &defs,
            };
            for values in variants(t) {
                let what = format!("{} {arch} {}", t.id, Value::Object(values.clone()));
                let started = std::time::Instant::now();
                match check(&ctx, t, arch, &values, &base).await {
                    Ok(report) => {
                        passed += 1;
                        println!(
                            "ok   {what} ({:.1} s)\n{report}",
                            started.elapsed().as_secs_f64()
                        );
                    }
                    Err(e) => {
                        println!("FAIL {what}\n{e}\n");
                        failures.push(what);
                    }
                }
            }
        }
    }
    println!("\n{passed} passed, {} failed", failures.len());
    assert!(failures.is_empty(), "failed: {failures:#?}");
}
