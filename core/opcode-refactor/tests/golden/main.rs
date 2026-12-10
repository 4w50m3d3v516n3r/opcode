//! Golden tests (refactoring spec §9): every case in `tests/refactor/golden`
//! has `input/`, `params.json` and `expected/`. The harness asks clangd for
//! the refactoring as the IDE does, plans and applies it through
//! `opcode-refactor`, and checks:
//!
//! 1. the result equals `expected/` byte for byte;
//! 2. undo restores `input/` and redo restores `expected/`;
//! 3. `input/` and `expected/` both compile with GCC at every declared
//!    standard; with a `main`, both programs print the same and exit alike.
//!
//! Tools come from `OPCODE_MSYS2_BIN` (default `C:\msys64\ucrt64\bin`). When
//! clangd or GCC is missing the test is skipped, unless
//! `OPCODE_GOLDEN_REQUIRED=1` (CI). `OPCODE_GOLDEN_CASE=<name>` runs one
//! case (`<prefix>*`: the cases starting with it); `OPCODE_GOLDEN_BLESS=1` writes a missing `expected/` from the result
//! (review it before committing). A case with `knownDefect` documents a
//! clangd defect: its result must still fail check 3.

mod clangd;
mod engine;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use opcode_refactor::guard::Guard;
use opcode_refactor::paths::path_to_uri;
use opcode_refactor::plan::Source;
use opcode_refactor::session::{PlanRequest, Session};
use serde::Deserialize;
use serde_json::{Value, json};

use clangd::Clangd;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Params {
    /// A clangd tweak id (`ExtractVariable`), `rename` or `fixit`.
    refactoring: String,
    /// The file the refactoring starts in.
    file: String,
    /// Select this text…
    select: Option<String>,
    /// …or put the cursor at the start of this text…
    cursor: Option<String>,
    /// …at its n-th occurrence (1-based).
    #[serde(default = "one")]
    nth: usize,
    /// `rename`: the new name.
    new_name: Option<String>,
    /// Include directories (`-I`), relative to the case.
    #[serde(default)]
    include_dirs: Vec<String>,
    /// `engine.renameFile`: the new path of `file`, relative to the case.
    #[serde(default)]
    new_path: Option<String>,
    /// `fixit`: the diagnostic code (e.g. a clang-tidy check name).
    diagnostic: Option<String>,
    /// clang-tidy checks clangd runs (written to `.clangd`).
    #[serde(default)]
    clang_tidy: Vec<String>,
    /// Language standards both trees must compile with, e.g. `c++17`.
    standards: Vec<String>,
    /// The clangd major version the case was recorded with.
    clangd: u32,
    /// A defect of the recorded clangd: the result is expected NOT to
    /// compile or to behave differently. The case fails once the defect is
    /// gone, so it is noticed and the case updated.
    known_defect: Option<String>,
    /// Why the result is meant to behave differently (an engine case whose
    /// plan warns about exactly that, e.g. a stringified macro argument).
    /// The case fails if both trees behave alike.
    expect_behaviour_change: Option<String>,
    /// `engine.changeSignature`: the new signature, as signature/plan takes
    /// it (parameters, returnType, const, noexcept, nodiscard, or a mode:
    /// parameterObject, static, toFree, toMember); `engine.encapsulateField`:
    /// field/encapsulate's getter, setter and field; `engine.classes`:
    /// class/plan's mode, members, name and base; `engine.introduceConstant`:
    /// constant/introduce's name, form and scope; `engine.macroTo*`: the form;
    /// `engine.fileLocal`: names; `engine.opaque`: source, create.
    signature: Option<serde_json::Value>,
    /// Extra clangd arguments (e.g. `--hidden-features`).
    #[serde(default)]
    clangd_args: Vec<String>,

    // Engine cases (`engine.*`).
    /// Build configurations with their defines (default: one, none).
    #[serde(default)]
    configs: Vec<ConfigSpec>,
    #[serde(default)]
    overloads: bool,
    #[serde(default)]
    comments: bool,
    #[serde(default)]
    strings: bool,
    /// Also apply the optional (flagged) edits.
    #[serde(default)]
    select_optional: bool,
    /// The plan's warning and blocker codes, exactly.
    #[serde(default)]
    expect_warnings: Vec<String>,
    #[serde(default)]
    expect_blockers: Vec<String>,
    /// The engine refuses with an error containing this text.
    expect_error: Option<String>,
    /// Apply the plan (negative cases only check the notes).
    #[serde(default = "yes")]
    apply: bool,
    /// Rename back and compare with the input.
    #[serde(default = "yes")]
    round_trip: bool,
    /// `engine.inline`: every use (else only the one at the cursor).
    #[serde(default = "yes")]
    all: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct ConfigSpec {
    name: String,
    #[serde(default)]
    defines: Vec<String>,
}

impl Params {
    fn configs(&self) -> Vec<ConfigSpec> {
        if self.configs.is_empty() {
            vec![ConfigSpec {
                name: "default".into(),
                defines: vec![],
            }]
        } else {
            self.configs.clone()
        }
    }
}

fn yes() -> bool {
    true
}

fn one() -> usize {
    1
}

const SKIP: [&str; 3] = ["compile_commands.json", ".clangd", ".cache"];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/refactor/golden")
}

fn tools() -> Option<PathBuf> {
    let bin = std::env::var_os("OPCODE_MSYS2_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\msys64\ucrt64\bin"));
    (bin.join("clangd.exe").is_file() && bin.join("g++.exe").is_file()).then_some(bin)
}

/// Every file of a tree, relative path → text (tool files skipped).
fn read_tree(dir: &Path) -> BTreeMap<String, String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if SKIP.contains(&name.as_str()) || name.ends_with(".exe") {
                continue;
            }
            let p = e.path();
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                let rel = p
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(
                    rel,
                    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display())),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

fn write_tree(dir: &Path, files: &BTreeMap<String, String>) {
    let _ = std::fs::remove_dir_all(dir);
    for (rel, text) in files {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
}

fn sources(files: &BTreeMap<String, String>) -> Vec<String> {
    files
        .keys()
        .filter(|k| [".c", ".cc", ".cpp", ".cxx"].iter().any(|x| k.ends_with(x)))
        .cloned()
        .collect()
}

fn diff(
    what: &str,
    want: &BTreeMap<String, String>,
    got: &BTreeMap<String, String>,
) -> Option<String> {
    if want == got {
        return None;
    }
    let mut s = format!("{what} differs:\n");
    for k in want
        .keys()
        .chain(got.keys().filter(|k| !want.contains_key(*k)))
    {
        match (want.get(k), got.get(k)) {
            (Some(a), Some(b)) if a == b => {}
            (a, b) => s.push_str(&format!(
                "--- {k} (expected)\n{}\n--- {k} (actual)\n{}\n",
                a.map_or("<missing>", String::as_str),
                b.map_or("<missing>", String::as_str)
            )),
        }
    }
    Some(s)
}

/// The LSP range of the n-th occurrence of `needle` (UTF-16 columns).
fn find(text: &str, needle: &str, nth: usize, zero_width: bool) -> Value {
    let (at, _) = text
        .match_indices(needle)
        .nth(nth - 1)
        .unwrap_or_else(|| panic!("'{needle}' (occurrence {nth}) not found"));
    let pos = |off: usize| {
        let p = opcode_refactor::plan::position_of(text, off);
        json!({"line": p.line, "character": p.character})
    };
    let end = if zero_width { at } else { at + needle.len() };
    json!({"start": pos(at), "end": pos(end)})
}

fn compile_db(dir: &Path, bin: &Path, files: &BTreeMap<String, String>, std: &str) {
    let entries: Vec<Value> = sources(files)
        .iter()
        .map(|f| {
            let cc = if f.ends_with(".c") {
                "gcc.exe"
            } else {
                "g++.exe"
            };
            json!({
                "directory": dir,
                "file": dir.join(f),
                "arguments": [bin.join(cc), format!("-std={std}"), "-c", f],
            })
        })
        .collect();
    std::fs::write(
        dir.join("compile_commands.json"),
        serde_json::to_string_pretty(&entries).unwrap(),
    )
    .unwrap();
}

/// Compile a tree at a standard; with a `main`, run it: (stdout, exit code).
fn build_and_run(
    dir: &Path,
    bin: &Path,
    std: &str,
    flags: &[String],
) -> Result<Option<(String, i32)>, String> {
    let files = read_tree(dir);
    let srcs = sources(&files);
    let c = srcs.iter().all(|f| f.ends_with(".c"));
    let compiler = bin.join(if c { "gcc.exe" } else { "g++.exe" });
    let has_main = files.values().any(|t| t.contains("int main("));
    let path = format!(
        "{};{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let mut cmd = Command::new(&compiler);
    cmd.current_dir(dir)
        .env("PATH", &path)
        .arg(format!("-std={std}"))
        .args(flags)
        .arg("-Wall")
        .args(&srcs);
    if has_main {
        cmd.args(["-o", "golden.exe"]);
    } else {
        cmd.arg("-fsyntax-only");
    }
    let out = cmd
        .output()
        .map_err(|e| format!("{}: {e}", compiler.display()))?;
    if !out.status.success() {
        return Err(format!(
            "{} does not compile with -std={std}:\n{}",
            dir.display(),
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    if !has_main {
        return Ok(None);
    }
    let run = Command::new(dir.join("golden.exe"))
        .current_dir(dir)
        .env("PATH", &path)
        .output()
        .map_err(|e| e.to_string())?;
    Ok(Some((
        String::from_utf8_lossy(&run.stdout).into_owned(),
        run.status.code().unwrap_or(-1),
    )))
}

fn clangd_major(bin: &Path) -> u32 {
    let out = Command::new(bin.join("clangd.exe"))
        .arg("--version")
        .output()
        .unwrap();
    let s = String::from_utf8_lossy(&out.stdout);
    s.split("version ")
        .nth(1)
        .and_then(|v| v.split('.').next())
        .and_then(|m| m.trim().parse().ok())
        .unwrap_or(0)
}

/// The workspace edit clangd produces for a case.
async fn clangd_edit(
    c: &mut Clangd,
    p: &Params,
    path: &Path,
    text: &str,
    diags: &[Value],
) -> Result<Value, String> {
    let uri = path_to_uri(path);
    let range = match (&p.select, &p.cursor) {
        (Some(s), _) => find(text, s, p.nth, false),
        (None, Some(s)) => find(text, s, p.nth, true),
        (None, None) => {
            json!({"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}})
        }
    };
    if p.refactoring == "rename" {
        let new_name = p.new_name.as_deref().ok_or("rename needs newName")?;
        return c
            .request(
                "textDocument/rename",
                json!({"textDocument": {"uri": uri}, "position": range["start"], "newName": new_name}),
            )
            .await
            .map_err(|e| format!("rename failed: {e}"));
    }
    let context_diags: Vec<Value> = if p.refactoring == "fixit" {
        let code = p.diagnostic.as_deref().ok_or("fixit needs diagnostic")?;
        diags
            .iter()
            .filter(|d| d["code"] == code)
            .cloned()
            .collect()
    } else {
        vec![]
    };
    let range = if p.refactoring == "fixit" {
        context_diags
            .first()
            .ok_or("the diagnostic was not reported")?["range"]
            .clone()
    } else {
        range
    };
    let actions = c
        .request(
            "textDocument/codeAction",
            json!({"textDocument": {"uri": uri}, "range": range, "context": {"diagnostics": context_diags}}),
        )
        .await
        .map_err(|e| format!("codeAction failed: {e}"))?;
    let actions = actions.as_array().cloned().unwrap_or_default();
    let action = actions
        .iter()
        .find(|a| {
            if p.refactoring == "fixit" {
                a["kind"] == "quickfix" && a.get("edit").is_some()
            } else {
                a["command"]["arguments"][0]["tweakID"] == p.refactoring.as_str()
            }
        })
        .ok_or_else(|| {
            let offered: Vec<String> = actions
                .iter()
                .map(|a| {
                    a["command"]["arguments"][0]["tweakID"]
                        .as_str()
                        .unwrap_or(a["title"].as_str().unwrap_or("?"))
                        .to_string()
                })
                .collect();
            format!(
                "clangd does not offer {} here; it offers {offered:?}",
                p.refactoring
            )
        })?
        .clone();
    if let Some(edit) = action.get("edit") {
        return Ok(edit.clone());
    }
    c.captured.clear();
    let cmd = &action["command"];
    // clangd reports the refused applyEdit as an error; the edit is captured.
    let _ = c
        .request(
            "workspace/executeCommand",
            json!({"command": cmd["command"], "arguments": cmd["arguments"]}),
        )
        .await;
    c.captured
        .pop()
        .ok_or_else(|| "clangd sent no edit".to_string())
}

async fn run_case(dir: &Path, bin: &Path, work: &Path) -> Result<(), String> {
    let p: Params = serde_json::from_str(
        &std::fs::read_to_string(dir.join("params.json"))
            .map_err(|e| format!("params.json: {e}"))?,
    )
    .map_err(|e| format!("params.json: {e}"))?;
    if p.refactoring.starts_with("engine.") {
        return engine::run_case(dir, bin, work, &p).await;
    }
    let input = read_tree(&dir.join("input"));
    let expected_dir = dir.join("expected");
    let bless = std::env::var_os("OPCODE_GOLDEN_BLESS").is_some() && !expected_dir.exists();
    let std0 = p.standards.first().ok_or("standards is empty")?;

    let version = clangd_major(bin);
    let note = if version != p.clangd {
        format!(
            " (recorded with clangd {}, running clangd {version})",
            p.clangd
        )
    } else {
        String::new()
    };

    write_tree(work, &input);
    compile_db(work, bin, &input, std0);
    if !p.clang_tidy.is_empty() {
        std::fs::write(
            work.join(".clangd"),
            format!(
                "Diagnostics:\n  ClangTidy:\n    Add: [{}]\n",
                p.clang_tidy.join(", ")
            ),
        )
        .unwrap();
    }

    let path = work.join(&p.file);
    let text = input
        .get(&p.file)
        .ok_or_else(|| format!("{} is not in input/", p.file))?;
    let mut c = Clangd::start(bin, work, &p.clangd_args).await;
    // Open every file, as an editor session would: clangd only renames
    // across files it has seen.
    for (rel, t) in input.iter().filter(|(r, _)| **r != p.file) {
        if [".c", ".cc", ".cpp", ".cxx", ".h", ".hpp"]
            .iter()
            .any(|x| rel.ends_with(x))
        {
            c.open(&work.join(rel), t).await;
        }
    }
    let diags = c.open(&path, text).await;
    let edit = clangd_edit(&mut c, &p, &path, text, &diags)
        .await
        .map_err(|e| e + &note);
    c.shutdown().await;
    let edit = edit?;

    let mut session = Session::new(Guard {
        root: Some(work.to_path_buf()),
        protected: vec![bin.parent().unwrap_or(bin).to_path_buf()],
        excluded: vec![],
    });
    let req = PlanRequest {
        kind: format!("clangd.{}", p.refactoring),
        title: p.refactoring.clone(),
        source: Source::Clangd,
        params: json!({}),
        steps: vec![],
        atomic: true,
        warnings: vec![],
        blockers: vec![],
    };
    let none = BTreeMap::new();
    let plan = session.plan_workspace_edit(req, &edit, &none)?;
    if let Some(b) = plan.blockers.first() {
        return Err(format!("blocked: {}", b.message));
    }
    session.apply(plan.id, &none).map_err(|e| e.to_string())?;
    let result = read_tree(work);

    if bless {
        write_tree(&expected_dir, &result);
        eprintln!("blessed {}", expected_dir.display());
    }
    let expected = read_tree(&expected_dir);
    if let Some(d) = diff("result", &expected, &result) {
        return Err(d + &note);
    }
    session.undo(&none).map_err(|e| format!("undo: {e}"))?;
    if let Some(d) = diff("after undo", &input, &read_tree(work)) {
        return Err(d);
    }
    session.redo(&none).map_err(|e| format!("redo: {e}"))?;
    if let Some(d) = diff("after redo", &expected, &read_tree(work)) {
        return Err(d);
    }

    // Both trees compile and behave alike.
    let (a, b) = (
        work.with_extension("input"),
        work.with_extension("expected"),
    );
    write_tree(&a, &input);
    write_tree(&b, &expected);
    let behaviour = p.standards.iter().try_for_each(|std| {
        let ra = build_and_run(&a, bin, std, &[])?;
        let rb = build_and_run(&b, bin, std, &[])?;
        if ra != rb {
            return Err(format!(
                "behaviour differs with -std={std}: input {ra:?}, expected {rb:?}"
            ));
        }
        Ok(())
    });
    for d in [work, &a, &b] {
        let _ = std::fs::remove_dir_all(d);
    }
    match (behaviour, &p.known_defect) {
        (r, None) => r,
        (Err(_), Some(_)) => Ok(()),
        (Ok(()), Some(d)) => Err(format!(
            "the known clangd defect no longer reproduces{note} ({d}): update the case"
        )),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn golden() {
    let Some(bin) = tools() else {
        assert!(
            std::env::var_os("OPCODE_GOLDEN_REQUIRED").is_none(),
            "clangd/g++ not found; set OPCODE_MSYS2_BIN"
        );
        eprintln!("golden tests skipped: clangd or g++ not found");
        return;
    };
    let only = std::env::var("OPCODE_GOLDEN_CASE").ok();
    let mut cases: Vec<PathBuf> = std::fs::read_dir(root())
        .expect("tests/refactor/golden")
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("params.json").is_file())
        .filter(|p| {
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            only.as_deref().is_none_or(|o| match o.strip_suffix('*') {
                Some(prefix) => name.starts_with(prefix),
                None => name == o,
            })
        })
        .collect();
    cases.sort();
    assert!(!cases.is_empty(), "no golden cases");
    // The long, real name: TEMP is an 8.3 name on CI (RUNNER~1), and clangd
    // reports long paths.
    let temp = std::env::temp_dir();
    let temp = opcode_refactor::paths::resolved(&temp).unwrap_or(temp);
    let base = temp.join(format!("opcode-golden-{}", std::process::id()));
    let mut failures = vec![];
    let engine = engine::exe();
    for case in &cases {
        let name = case.file_name().unwrap().to_string_lossy().to_string();
        if engine.is_none() && name.starts_with("engine-") {
            eprintln!("skip {name} (opcode-refactord is not built)");
            continue;
        }
        let work = base.join(&name);
        match run_case(case, &bin, &work).await {
            Ok(()) => eprintln!("ok   {name}"),
            Err(e) => {
                eprintln!("FAIL {name}");
                failures.push(format!("{name}: {e}"));
            }
        }
    }
    engine::shutdown().await;
    let _ = std::fs::remove_dir_all(&base);
    assert!(
        failures.is_empty(),
        "{} of {} golden cases failed:\n\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n\n")
    );
}
