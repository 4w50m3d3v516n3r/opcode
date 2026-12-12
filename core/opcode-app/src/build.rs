//! Build & run service (ADR-011): configure/build/rebuild/clean/build file
//! for CMake, Makefile and quick projects in the validated toolchain of the
//! active architecture; streamed log lines with sections and problems; run
//! profiles; assembly/preprocessed/PE views; templates.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use opcode_build::cmake::{self, ConfigureOptions, Target};
use opcode_build::log::{Sectionizer, Timing, log_offset, timings_since};
use opcode_build::matchers::{Diagnostic, Matchers};
use opcode_build::project::{self, Project, ProjectKind, RunProfile};
use opcode_build::quick;
use opcode_build::runner::{CancelToken, Step, run_step};
use opcode_build::template::{self, TemplateDef};
use opcode_build::views::{self, PeInfo, ViewKind};
use opcode_toolchain::model::ToolchainDef;
use opcode_toolchain::store::ToolchainConfig;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::state::AppState;
use crate::toolchains::{Toolchains, active_arch, definitions};
use crate::workspace::Workspace;

pub const EVT_STARTED: &str = "build://started";
pub const EVT_LINE: &str = "build://line";
pub const EVT_PROBLEM: &str = "build://problem";
pub const EVT_FINISHED: &str = "build://finished";

#[derive(Default)]
pub struct Build {
    running: Mutex<Option<CancelToken>>,
    next_id: AtomicU64,
    /// Build folder → targets from the last configure.
    targets: Mutex<HashMap<PathBuf, Vec<Target>>>,
}

struct Ctx {
    root: Option<PathBuf>,
    project: Option<Project>,
    arch: String,
    config: String,
    cfg: Option<ToolchainConfig>,
    defs: Vec<ToolchainDef>,
}

impl Ctx {
    fn new(state: &AppState, tc: &Toolchains, ws: &Workspace) -> Self {
        let arch = active_arch(state);
        let config = state
            .settings
            .lock()
            .unwrap()
            .get("build.configuration")
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_else(|| "Debug".into());
        let root = ws.root();
        Self {
            project: root.as_deref().map(project::detect),
            root,
            cfg: tc.config_for(&arch),
            defs: definitions(state),
            arch,
            config,
        }
    }

    fn kind(&self) -> ProjectKind {
        self.project
            .as_ref()
            .map(|p| p.kind)
            .unwrap_or(ProjectKind::None)
    }

    fn build_dir(&self) -> Option<PathBuf> {
        self.root
            .as_deref()
            .map(|r| project::build_dir(r, &self.arch, &self.config))
    }

    fn toolchain(&self) -> Result<&ToolchainConfig, String> {
        self.cfg.as_ref().ok_or_else(|| {
            let env = if self.arch == "x86" {
                "MSYS2 MINGW32 (enable 32-bit)"
            } else {
                "MSYS2 UCRT64"
            };
            format!(
                "No validated {} toolchain. Open Toolchain Setup, select {env} and validate it.",
                self.arch
            )
        })
    }

    fn vars(&self) -> Vec<(String, Option<String>)> {
        self.cfg
            .as_ref()
            .map(|c| c.environment.variables(&c.extra_dirs()))
            .unwrap_or_default()
    }

    fn quick_base(state: &AppState) -> PathBuf {
        state
            .paths
            .logs
            .parent()
            .map(|p| p.join("quick"))
            .unwrap_or_else(|| std::env::temp_dir().join("opcode-quick"))
    }
}

/// `opcode.exe --nasm-dwarf`: adds DWARF line tables to NASM objects (ADR-010).
fn dwarf_tool() -> Option<cmake::DwarfTool> {
    let exe = std::env::current_exe().ok()?;
    let s = exe.display().to_string();
    let program = PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s));
    Some(cmake::DwarfTool {
        program,
        args: vec!["--nasm-dwarf".into()],
    })
}

fn tool(cfg: &ToolchainConfig, id: &str) -> Result<PathBuf, String> {
    cfg.tools.get(id).map(|t| t.path.clone()).ok_or_else(|| {
        format!(
            "{id} is not available in the {} toolchain; install it from Toolchain Setup.",
            cfg.environment.arch()
        )
    })
}

fn targets_for(b: &Build, build_dir: &Path, root: &Path) -> Vec<Target> {
    if let Some(t) = b.targets.lock().unwrap().get(build_dir) {
        return t.clone();
    }
    let t = cmake::read_codemodel(build_dir, root).unwrap_or_default();
    if !t.is_empty() {
        b.targets
            .lock()
            .unwrap()
            .insert(build_dir.to_path_buf(), t.clone());
    }
    t
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InfoTarget {
    name: String,
    kind: String,
    output: Option<PathBuf>,
}

/// Project, configuration and targets for the build UI.
#[tauri::command]
pub fn build_info(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    b: State<'_, Build>,
) -> Value {
    let ctx = Ctx::new(&state, &tc, &ws);
    let build_dir = ctx.build_dir();
    let configured = build_dir.as_deref().is_some_and(cmake::is_configured);
    let targets: Vec<Target> = match (&ctx.root, &build_dir) {
        (Some(r), Some(d)) if ctx.kind() == ProjectKind::Cmake && configured => {
            targets_for(&b, d, r)
        }
        _ => vec![],
    };
    let executables: Vec<String> = targets
        .iter()
        .filter(|t| t.is_executable())
        .map(|t| t.name.clone())
        .collect();
    let profiles = ctx
        .project
        .as_ref()
        .map(|p| project::run_profiles(&p.file, &ctx.arch, &executables))
        .unwrap_or_default();
    let needs_fresh = match (&build_dir, &ctx.cfg) {
        (Some(d), Some(c)) if configured => cmake::compiler_changed(d, c),
        _ => false,
    };
    json!({
        "project": ctx.project,
        "arch": ctx.arch,
        "config": ctx.config,
        "buildDir": build_dir,
        "configured": configured,
        "needsFresh": needs_fresh,
        "toolchainReady": ctx.cfg.as_ref().is_some_and(|c| c.status == opcode_toolchain::store::ConfigStatus::Ready),
        "toolchainError": ctx.toolchain().err(),
        "targets": targets.iter().map(|t| InfoTarget { name: t.name.clone(), kind: t.kind.clone(), output: t.output().cloned() }).collect::<Vec<_>>(),
        "runProfiles": profiles,
        "running": b.running.lock().unwrap().is_some(),
    })
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Configure,
    Build,
    Rebuild,
    Clean,
    BuildFile,
    /// Build, then run `ctest` (CMake projects; refactoring verification).
    Test,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunArgs {
    action: Action,
    /// Active editor file (quick projects, build file).
    #[serde(default)]
    file: Option<String>,
    /// Configure with `--fresh`.
    #[serde(default)]
    fresh: bool,
    /// Build only these CMake targets.
    #[serde(default)]
    targets: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: u64,
    ok: bool,
    cancelled: bool,
    duration_ms: u64,
    errors: usize,
    warnings: usize,
    problems: Vec<Diagnostic>,
    timings: Vec<Timing>,
    /// Failure that was not a tool's output (missing toolchain, no file, ...).
    message: Option<String>,
    /// Quick projects: the program that was built.
    program: Option<PathBuf>,
    /// `build/compile_commands.json` changed: language servers should reload.
    compile_commands_changed: bool,
    /// `test`: the `ctest` results (None: the project has no ctest step).
    tests: Option<cmake::TestResults>,
    /// Build request → first tool process started (budget: < 50 ms incremental).
    trigger_to_spawn_ms: Option<f64>,
}

/// One running build: event emission, problem collection, sections.
struct Session<'a> {
    app: &'a AppHandle,
    id: u64,
    matchers: Matchers,
    sections: Sectionizer,
    problems: Vec<Diagnostic>,
    seen: HashSet<(PathBuf, u32, u32, String)>,
    cancel: CancelToken,
    vars: Vec<(String, Option<String>)>,
    compile_commands_changed: bool,
    first_spawn: Option<Instant>,
    tests: Option<cmake::TestResults>,
}

impl Session<'_> {
    fn info(&mut self, section: &str, text: &str, stream: &str) {
        let _ = self.app.emit(
            EVT_LINE,
            json!({ "id": self.id, "text": text, "stream": stream, "section": section }),
        );
    }

    /// Run a step; returns whether it succeeded.
    async fn step(&mut self, step: &Step, section: &str) -> bool {
        self.info(section, &format!("> {}", step.display()), "cmd");
        let app = self.app;
        let id = self.id;
        let cwd = step.cwd.clone();
        let mut current = section.to_string();
        let matchers = &self.matchers;
        let sections = &mut self.sections;
        let problems = &mut self.problems;
        let seen = &mut self.seen;
        let outcome = run_step(step, &self.vars, &self.cancel, |is_err, line| {
            // Configure and test output stay in their section; build output
            // follows targets.
            if section != "Configure" && section != "Test" {
                current = sections.section(line).to_string();
            }
            let diag = matchers.match_line(line, &cwd);
            // The line carries its problem so the log can link it.
            let _ = app.emit(
                EVT_LINE,
                json!({ "id": id, "text": line, "stream": if is_err { "err" } else { "out" }, "section": current, "problem": diag }),
            );
            if let Some(d) = diag
                && seen.insert((d.file.clone(), d.line, d.column, d.message.clone()))
            {
                let _ = app.emit(EVT_PROBLEM, json!({ "id": id, "problem": d }));
                problems.push(d);
            }
        })
        .await;
        if self.first_spawn.is_none() {
            self.first_spawn = outcome.spawned_at;
        }
        let msg = if let Some(e) = &outcome.spawn_error {
            format!("could not start: {e}")
        } else if outcome.cancelled {
            "cancelled".to_string()
        } else {
            format!(
                "{} (exit code {}, {:.1} s)",
                if outcome.ok() { "done" } else { "failed" },
                outcome
                    .code
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "?".into()),
                outcome.duration_ms as f64 / 1000.0
            )
        };
        let stream = if outcome.ok() { "info" } else { "error" };
        self.info(section, &msg, stream);
        outcome.ok()
    }
}

struct RunGuard<'a>(&'a Build);
impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        *self.0.running.lock().unwrap() = None;
    }
}

#[tauri::command]
pub async fn build_run(
    app: AppHandle,
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    b: State<'_, Build>,
    args: RunArgs,
) -> Result<Value, String> {
    let cancel = CancelToken::default();
    {
        let mut r = b.running.lock().unwrap();
        if r.is_some() {
            return Err("A build is already running.".into());
        }
        *r = Some(cancel.clone());
    }
    let _guard = RunGuard(&b);
    let id = b.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let ctx = Ctx::new(&state, &tc, &ws);
    let started = Instant::now();
    let title = format!("{:?}", args.action);
    let _ = app.emit(
        EVT_STARTED,
        json!({ "id": id, "action": args.action_name(), "arch": ctx.arch, "config": ctx.config, "title": title }),
    );
    let (matchers, matcher_errors) = Matchers::from_defs(&ctx.defs);
    let mut s = Session {
        app: &app,
        id,
        matchers,
        sections: Sectionizer::new("Configure", &[]),
        problems: vec![],
        seen: HashSet::new(),
        cancel: cancel.clone(),
        vars: ctx.vars(),
        compile_commands_changed: false,
        first_spawn: None,
        tests: None,
    };
    for e in matcher_errors {
        s.info("Configure", &e, "error");
    }
    let mut timings = vec![];
    let mut program = None;
    let result: Result<bool, String> = async {
        let cfg = ctx.toolchain()?.clone();
        match ctx.kind() {
            ProjectKind::Cmake => {
                let root = ctx.root.clone().expect("cmake project has a root");
                let dir = ctx.build_dir().expect("root");
                run_cmake(&mut s, &b, &state, &ctx, &cfg, &root, &dir, &args, &mut timings).await
            }
            ProjectKind::Makefile => {
                let root = ctx.root.clone().expect("makefile project has a root");
                let make = tool(&cfg, "make")?;
                let jobs = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
                let mk = |title: &str, a: Vec<String>| Step {
                    title: title.into(),
                    program: make.clone(),
                    args: a,
                    cwd: root.clone(),
                };
                let build = mk("Build", vec![format!("-j{jobs}")]);
                let clean = mk("Clean", vec!["clean".into()]);
                Ok(match args.action {
                    Action::Configure => {
                        s.info("Build", "Makefile projects have no configure step.", "info");
                        true
                    }
                    Action::Build | Action::BuildFile | Action::Test => s.step(&build, "Build").await,
                    Action::Clean => s.step(&clean, "Clean").await,
                    Action::Rebuild => s.step(&clean, "Clean").await && s.step(&build, "Build").await,
                })
            }
            ProjectKind::None => {
                let file = args
                    .file
                    .as_deref()
                    .map(PathBuf::from)
                    .ok_or("No project: open a C, C++, NASM or GAS file to build it as a quick project, or open a CMake folder.")?;
                let plan = quick::plan(&file, &Ctx::quick_base(&state), &ctx.arch, &ctx.config, &ctx.defs, &cfg, dwarf_tool().as_ref())?;
                program = Some(plan.exe.clone());
                match args.action {
                    Action::Clean => {
                        let _ = std::fs::remove_dir_all(&plan.dir);
                        s.info("Clean", &format!("removed {}", plan.dir.display()), "info");
                        Ok(true)
                    }
                    Action::Configure => {
                        s.info("Build", "Single files need no configure step.", "info");
                        Ok(true)
                    }
                    _ => {
                        if args.action == Action::Rebuild {
                            let _ = std::fs::remove_dir_all(&plan.dir);
                        }
                        std::fs::create_dir_all(&plan.dir).map_err(|e| format!("{}: {e}", plan.dir.display()))?;
                        let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                        for st in &plan.steps {
                            let t0 = Instant::now();
                            if !s.step(st, &name).await {
                                return Ok(false);
                            }
                            timings.push(Timing {
                                output: st.title.clone(),
                                source: Some(file.clone()),
                                ms: t0.elapsed().as_millis() as u64,
                            });
                        }
                        Ok(true)
                    }
                }
            }
        }
    }
    .await;
    let (ok, message) = match result {
        Ok(ok) => (ok && !cancel.is_cancelled(), None),
        Err(m) => {
            s.info("Build", &m, "error");
            (false, Some(m))
        }
    };
    let errors = s
        .problems
        .iter()
        .filter(|p| p.severity == opcode_build::matchers::Severity::Error)
        .count();
    let warnings = s
        .problems
        .iter()
        .filter(|p| p.severity == opcode_build::matchers::Severity::Warning)
        .count();
    let summary = Summary {
        id,
        ok,
        cancelled: cancel.is_cancelled(),
        duration_ms: started.elapsed().as_millis() as u64,
        errors,
        warnings,
        problems: s.problems,
        timings,
        message,
        program,
        compile_commands_changed: s.compile_commands_changed,
        tests: s.tests,
        trigger_to_spawn_ms: s
            .first_spawn
            .map(|t| t.duration_since(started).as_secs_f64() * 1000.0),
    };
    let _ = app.emit(EVT_FINISHED, &summary);
    Ok(serde_json::to_value(summary).unwrap_or_default())
}

impl RunArgs {
    fn action_name(&self) -> &'static str {
        match self.action {
            Action::Configure => "configure",
            Action::Build => "build",
            Action::Rebuild => "rebuild",
            Action::Clean => "clean",
            Action::BuildFile => "buildFile",
            Action::Test => "test",
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_cmake(
    s: &mut Session<'_>,
    b: &Build,
    state: &AppState,
    ctx: &Ctx,
    cfg: &ToolchainConfig,
    root: &Path,
    dir: &Path,
    args: &RunArgs,
    timings: &mut Vec<Timing>,
) -> Result<bool, String> {
    let cmake_exe = tool(cfg, "cmake")?;
    let step = |title: &str, a: Vec<String>| Step {
        title: title.into(),
        program: cmake_exe.clone(),
        args: a,
        cwd: root.to_path_buf(),
    };
    let tc_file = state
        .paths
        .home
        .join("cmake")
        .join(format!("toolchain-{}.cmake", ctx.arch));
    // vcpkg manifest mode when the project has a vcpkg.json (ADR-012).
    let vcpkg = if root.join("vcpkg.json").is_file() {
        Some(crate::packages::vcpkg_for(state, &ctx.arch).ok_or(
            "This project uses vcpkg (vcpkg.json), but vcpkg is not installed. Install it from the Packages panel.",
        )?)
    } else {
        None
    };
    let expected_tc = match &vcpkg {
        Some(v) => v.toolchain(),
        None => tc_file.clone(),
    };
    let fresh = args.fresh
        || (cmake::is_configured(dir)
            && (cmake::compiler_changed(dir, cfg) || cmake::toolchain_changed(dir, &expected_tc)));
    let must_configure = args.action == Action::Configure
        || fresh
        || !cmake::is_configured(dir)
        || (vcpkg.is_some() && cmake::manifest_newer(root, dir));
    if args.action == Action::Clean && !cmake::is_configured(dir) {
        s.info(
            "Clean",
            "Nothing to clean: this configuration was never built.",
            "info",
        );
        return Ok(true);
    }
    if must_configure {
        if fresh && !args.fresh {
            s.info(
                "Configure",
                "The toolchain changed since the last configure: configuring from scratch.",
                "info",
            );
        }
        std::fs::create_dir_all(tc_file.parent().expect("has parent"))
            .map_err(|e| e.to_string())?;
        let mut tc_text = cmake::toolchain_file(&ctx.defs, cfg, dwarf_tool().as_ref());
        // Where Opcode keeps assembly packages (cmake/OpcodeAsmPackages.cmake).
        tc_text.push_str(&format!(
            "set(OPCODE_ASM_PACKAGES \"{}\" CACHE PATH \"\")\n",
            crate::packages::asm_store(state)
                .display()
                .to_string()
                .replace('\\', "/")
        ));
        std::fs::write(&tc_file, tc_text).map_err(|e| format!("{}: {e}", tc_file.display()))?;
        cmake::write_file_api_query(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let preset = project::preset_name(&ctx.arch, &ctx.config);
        let has_preset = cmake::preset_names(root).contains(&preset);
        let a = cmake::configure_args(&ConfigureOptions {
            root,
            build_dir: dir,
            config: &ctx.config,
            toolchain_file: &tc_file,
            preset: has_preset.then_some(preset.as_str()),
            fresh,
            vcpkg: vcpkg.as_ref(),
        });
        if !s.step(&step("Configure", a), "Configure").await {
            return Ok(false);
        }
        s.compile_commands_changed |= cmake::publish_compile_commands(root, dir).unwrap_or(false);
        match cmake::read_codemodel(dir, root) {
            Ok(t) => {
                s.sections = Sectionizer::new("Build", &t);
                b.targets.lock().unwrap().insert(dir.to_path_buf(), t);
            }
            Err(e) => s.info("Configure", &format!("targets unavailable: {e}"), "error"),
        }
        if args.action == Action::Configure {
            return Ok(true);
        }
    } else {
        let t = targets_for(b, dir, root);
        s.sections = Sectionizer::new("Build", &t);
        // Keep clangd on the active configuration.
        s.compile_commands_changed |= cmake::publish_compile_commands(root, dir).unwrap_or(false);
    }
    let offset = log_offset(dir);
    let ok = match args.action {
        Action::Clean => {
            s.step(&step("Clean", cmake::clean_args(dir)), "Clean")
                .await
        }
        Action::Build => {
            s.step(
                &step("Build", cmake::build_args(dir, &args.targets, false)),
                "Build",
            )
            .await
        }
        Action::Test => {
            let built = s
                .step(
                    &step("Build", cmake::build_args(dir, &args.targets, false)),
                    "Build",
                )
                .await;
            if !built {
                return Ok(false);
            }
            let report = cmake::ctest_report(dir);
            let _ = std::fs::remove_file(&report);
            let ctest = Step {
                title: "Test".into(),
                program: cmake_exe.with_file_name(format!("ctest{}", std::env::consts::EXE_SUFFIX)),
                args: cmake::ctest_args(dir, &ctx.config),
                cwd: root.to_path_buf(),
            };
            let passed = s.step(&ctest, "Test").await;
            s.tests = std::fs::read_to_string(&report)
                .ok()
                .map(|x| cmake::parse_junit(&x));
            passed
        }
        Action::Rebuild => {
            s.step(
                &step("Rebuild", cmake::build_args(dir, &args.targets, true)),
                "Build",
            )
            .await
        }
        Action::BuildFile => {
            let file = args.file.as_deref().ok_or("No file is open.")?;
            let db = views::load_compile_db(dir);
            let entry = views::find_entry(&db, Path::new(file)).ok_or_else(|| {
                format!("{file} is not compiled by this project (not in compile_commands.json).")
            })?;
            // The Ninja target: the object path relative to the build folder.
            let target = entry
                .ninja_output()
                .ok_or("CMake did not record this file's object output.")?;
            s.step(
                &step("Build file", cmake::build_args(dir, &[target], false)),
                "Build",
            )
            .await
        }
        Action::Configure => true,
    };
    if args.action != Action::Clean {
        let sources = views::sources_by_output(&views::load_compile_db(dir));
        *timings = timings_since(dir, offset, &sources);
    }
    Ok(ok)
}

#[tauri::command]
pub fn build_cancel(b: State<'_, Build>) -> bool {
    match b.running.lock().unwrap().as_ref() {
        Some(t) => {
            t.cancel();
            true
        }
        None => false,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpec {
    pub title: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    /// Started first (e.g. a server before its client).
    pub before: Option<Box<RunSpec>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpecArgs {
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub file: Option<String>,
}

fn spec_for(
    p: &RunProfile,
    all: &[RunProfile],
    root: &Path,
    build: &Path,
    outputs: &BTreeMap<String, PathBuf>,
    depth: u8,
) -> Result<RunSpec, String> {
    let program = match (&p.program, &p.target) {
        (Some(prog), _) => {
            let e = project::expand(prog, root, build, outputs);
            let pb = PathBuf::from(&e);
            if pb.is_absolute() { pb } else { root.join(pb) }
        }
        (None, Some(t)) => outputs.get(t).cloned().ok_or_else(|| {
            format!("No executable target '{t}' in this configuration. Build the project first.")
        })?,
        (None, None) => {
            return Err(format!(
                "Run profile '{}' names no program or target.",
                p.name
            ));
        }
    };
    if !program.is_file() {
        return Err(format!(
            "{} does not exist yet. Build the project first.",
            program.display()
        ));
    }
    let cwd = p
        .cwd
        .as_deref()
        .map(|c| PathBuf::from(project::expand(c, root, build, outputs)))
        .unwrap_or_else(|| root.to_path_buf());
    let before = match (&p.before, depth) {
        (Some(name), 0) => {
            let b = all.iter().find(|x| &x.name == name).ok_or_else(|| {
                format!("Run profile '{name}' (before '{}') does not exist.", p.name)
            })?;
            Some(Box::new(spec_for(b, all, root, build, outputs, 1)?))
        }
        _ => None,
    };
    Ok(RunSpec {
        title: p.name.clone(),
        program,
        args: p
            .args
            .iter()
            .map(|a| project::expand(a, root, build, outputs))
            .collect(),
        cwd,
        env: p.env.clone(),
        before,
    })
}

/// What Run starts: the program, arguments, folder and variables. The UI
/// starts it in a terminal with the toolchain environment.
#[tauri::command]
pub fn build_run_spec(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    b: State<'_, Build>,
    args: RunSpecArgs,
) -> Result<RunSpec, String> {
    let ctx = Ctx::new(&state, &tc, &ws);
    let cfg = ctx.toolchain()?;
    match ctx.kind() {
        ProjectKind::None => {
            let file = args
                .file
                .map(PathBuf::from)
                .ok_or("Open a source file to run it.")?;
            let plan = quick::plan(
                &file,
                &Ctx::quick_base(&state),
                &ctx.arch,
                &ctx.config,
                &ctx.defs,
                cfg,
                dwarf_tool().as_ref(),
            )?;
            if !plan.exe.is_file() {
                return Err(format!(
                    "{} does not exist yet. Build first.",
                    plan.exe.display()
                ));
            }
            Ok(RunSpec {
                title: file
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                program: plan.exe,
                args: vec![],
                cwd: file.parent().map(Path::to_path_buf).unwrap_or_default(),
                env: BTreeMap::new(),
                before: None,
            })
        }
        kind => {
            let root = ctx.root.clone().expect("project has a root");
            let project = ctx.project.as_ref().expect("project");
            let dir = ctx.build_dir().expect("root");
            let targets = if kind == ProjectKind::Cmake {
                targets_for(&b, &dir, &root)
            } else {
                vec![]
            };
            let outputs: BTreeMap<String, PathBuf> = targets
                .iter()
                .filter_map(|t| t.output().map(|o| (t.name.clone(), o.clone())))
                .collect();
            let exes: Vec<String> = targets
                .iter()
                .filter(|t| t.is_executable())
                .map(|t| t.name.clone())
                .collect();
            let profiles = project::run_profiles(&project.file, &ctx.arch, &exes);
            let p = match &args.profile {
                Some(name) => profiles
                    .iter()
                    .find(|p| &p.name == name)
                    .ok_or_else(|| format!("No run profile named '{name}'."))?,
                None => profiles.first().ok_or(if kind == ProjectKind::Makefile {
                    "Add a run profile with a \"program\" to opcode.project.json."
                } else {
                    "This project has no executable target. Build it first, or add a run profile to opcode.project.json."
                })?,
            };
            spec_for(p, &profiles, &root, &dir, &outputs, 0)
        }
    }
}

async fn capture(step: &Step, vars: &[(String, Option<String>)]) -> (bool, String, String) {
    let mut out = String::new();
    let mut err = String::new();
    let o = run_step(step, vars, &CancelToken::default(), |is_err, l| {
        let buf = if is_err { &mut err } else { &mut out };
        if buf.len() < 32 << 20 {
            buf.push_str(l);
            buf.push('\n');
        }
    })
    .await;
    if let Some(e) = &o.spawn_error {
        err.push_str(e);
    }
    (o.ok(), out, err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewArgs {
    file: String,
    kind: ViewKind,
}

/// Assembly (Intel/AT&T) or preprocessed output for a C/C++ file, with the
/// same flags as the build.
#[tauri::command]
pub async fn build_view(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    args: ViewArgs,
) -> Result<Value, String> {
    let ctx = Ctx::new(&state, &tc, &ws);
    let cfg = ctx.toolchain()?;
    let file = PathBuf::from(&args.file);
    match quick::Lang::of(&file) {
        Some(quick::Lang::C | quick::Lang::Cpp) => {}
        Some(_) => return Err("This file is already assembly. Assembly and preprocessed views are for C and C++ files.".into()),
        None => return Err("Assembly and preprocessed views are for C and C++ files.".into()),
    }
    let (compile, cwd) = match (ctx.kind(), ctx.build_dir()) {
        (ProjectKind::Cmake, Some(dir)) if cmake::is_configured(&dir) => {
            let db = views::load_compile_db(&dir);
            let e = views::find_entry(&db, &file).ok_or_else(|| {
                format!(
                    "{} is not compiled by this project's {} {} configuration.",
                    args.file, ctx.arch, ctx.config
                )
            })?;
            (e.args(), e.directory.clone())
        }
        (ProjectKind::Cmake, _) => {
            return Err("Configure the project first (Build: Configure).".into());
        }
        _ => {
            let plan = quick::plan(
                &file,
                &Ctx::quick_base(&state),
                &ctx.arch,
                &ctx.config,
                &ctx.defs,
                cfg,
                dwarf_tool().as_ref(),
            )?;
            (
                plan.compile,
                file.parent().map(Path::to_path_buf).unwrap_or_default(),
            )
        }
    };
    let a = views::view_args(&compile, args.kind)?;
    let step = Step {
        title: "view".into(),
        program: PathBuf::from(&a[0]),
        args: a[1..].to_vec(),
        cwd,
    };
    let (ok, out, err) = capture(&step, &ctx.vars()).await;
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let map = matches!(args.kind, ViewKind::AsmIntel | ViewKind::AsmAtt)
        .then(|| views::map_source_lines(&out, &name));
    Ok(json!({ "ok": ok, "text": out, "stderr": err, "command": step.display(), "map": map }))
}

/// Sections, imports, exports, headers and symbols of a built `.exe`/`.dll`/`.o`.
#[tauri::command]
pub async fn build_pe_info(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    ws: State<'_, Workspace>,
    file: String,
) -> Result<PeInfo, String> {
    let ctx = Ctx::new(&state, &tc, &ws);
    let cfg = ctx.toolchain()?;
    let path = PathBuf::from(&file);
    if !path.is_file() {
        return Err(format!("{file} does not exist. Build first."));
    }
    let objdump = tool(cfg, "objdump")?;
    let cwd = path.parent().map(Path::to_path_buf).unwrap_or_default();
    let vars = ctx.vars();
    let run = |prog: &PathBuf, a: &[&str]| Step {
        title: "pe".into(),
        program: prog.clone(),
        args: a
            .iter()
            .map(|s| s.to_string())
            .chain([file.clone()])
            .collect(),
        cwd: cwd.clone(),
    };
    let mut info = PeInfo {
        file: path.clone(),
        ..Default::default()
    };
    let (ok, h, err) = capture(&run(&objdump, &["-h"]), &vars).await;
    if !ok {
        return Err(format!("objdump could not read {file}: {}", err.trim()));
    }
    info.sections = views::parse_sections(&h);
    let (_, p, _) = capture(&run(&objdump, &["-p"]), &vars).await;
    views::parse_private_headers(&p, &mut info);
    if let Ok(nm) = tool(cfg, "nm") {
        let (_, n, _) = capture(&run(&nm, &["-C", "--defined-only", "-n"]), &vars).await;
        info.symbols = views::parse_symbols(&n, 20_000);
    }
    Ok(info)
}

/// Templates contributed by plugins.
pub fn templates(state: &AppState) -> Vec<TemplateDef> {
    let set = state.plugins.read().unwrap();
    let mut out = Vec::new();
    for p in &set.plugins {
        if let Some(v) = p.manifest.contributes.other.get("templates")
            && let Ok(list) = serde_json::from_value::<Vec<TemplateDef>>(v.clone())
        {
            out.extend(list.into_iter().map(|t| TemplateDef {
                plugin_dir: p.dir.clone(),
                ..t
            }));
        }
    }
    out
}

#[tauri::command]
pub fn templates_list(state: State<'_, AppState>) -> Vec<TemplateDef> {
    templates(&state)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateArgs {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    values: serde_json::Map<String, Value>,
    /// Parent folder (create) — the project goes into `<parent>\<name>`.
    #[serde(default)]
    parent: Option<String>,
}

/// MSYS2 packages the template needs that are missing in the active
/// architecture's environment.
#[tauri::command]
pub async fn templates_missing_packages(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: TemplateArgs,
) -> Result<Value, String> {
    let def = templates(&state)
        .into_iter()
        .find(|t| t.id == args.id)
        .ok_or_else(|| format!("unknown template {}", args.id))?;
    let arch = active_arch(&state);
    let vars = template::variables(&def, "x", &args.values)?;
    let wanted = template::packages(&def, &vars);
    let Some(cfg) = tc.config_for(&arch) else {
        return Ok(json!({ "missing": [], "arch": arch, "canInstall": false }));
    };
    let names: Vec<String> = wanted
        .iter()
        .filter_map(|p| cfg.environment.package(p))
        .collect();
    let Some(pacman) = cfg.environment.pacman() else {
        return Ok(json!({ "missing": [], "unknown": names, "arch": arch, "canInstall": false }));
    };
    if names.is_empty() {
        return Ok(json!({ "missing": [], "arch": arch, "canInstall": true }));
    }
    let step = Step {
        title: "pacman -Q".into(),
        program: pacman,
        args: std::iter::once("-Q".to_string())
            .chain(names.iter().cloned())
            .collect(),
        cwd: std::env::temp_dir(),
    };
    let (_, _, err) = capture(&step, &[]).await;
    let missing: Vec<&String> = names
        .iter()
        .filter(|n| err.contains(&format!("'{n}'")))
        .collect();
    Ok(json!({
        "missing": missing,
        "arch": arch,
        "canInstall": true,
        "msys2Root": cfg.environment.msys2_root(),
    }))
}

#[tauri::command(async)]
pub fn templates_create(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: TemplateArgs,
) -> Result<template::Created, String> {
    let def = templates(&state)
        .into_iter()
        .find(|t| t.id == args.id)
        .ok_or_else(|| format!("unknown template {}", args.id))?;
    let parent = args.parent.ok_or("Choose a folder for the new project.")?;
    template::valid_project_name(&args.name)?;
    let dest = PathBuf::from(parent).join(&args.name);
    let created = template::create(&def, &dest, &args.name, &args.values)?;
    // The project is complete either way; without clang-format its braces
    // stay as the template has them.
    let brace = state.settings.lock().unwrap().get("format.braceStyle");
    if let Some(brace) = brace.as_ref().and_then(Value::as_str)
        && let Some(exe) = crate::format::clang_format(&state, &tc)
        && let Err(e) = opcode_refactor::format::format_new_files(&exe, &created.files, brace)
    {
        crate::applog::log(format!("format.braceStyle for {}: {e}", args.name));
    }
    Ok(created)
}
