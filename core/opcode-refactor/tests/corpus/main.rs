//! The refactoring corpus (ADR-020): pinned open-source C and C++ projects.
//! Each is downloaded (checked against its SHA-256), configured with CMake
//! and the MSYS2 toolchain, built and tested as a baseline; then randomly
//! chosen places of its own sources are refactored through the real engine
//! and plan session, one after the other, each followed by a build and the
//! project's tests: a rename of an identifier, an extract function of one to
//! three statements, or a change signature that adds an `int` parameter
//! (with a default in C++, a literal at every call in C; R2). A refactoring
//! the engine plans as Safe must keep the project building and passing; one
//! that does not is a failure, written to `target/corpus/failures/` for
//! reduction into a golden case, and undone.
//!
//! Runs only with `OPCODE_CORPUS=1` (a CI job, nightly). `OPCODE_CORPUS_PROJECT`
//! picks one project, `OPCODE_CORPUS_RENAMES` the refactorings per project
//! (default 5), `OPCODE_CORPUS_KINDS` which (default
//! `rename,extract,signature`), `OPCODE_CORPUS_SEED` the seed (default: the
//! day). Tools come
//! from `OPCODE_MSYS2_BIN` (default `C:\msys64\ucrt64\bin`), the engine from
//! `OPCODE_REFACTORD` (default: the testing build).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use opcode_refactor::compiledb::CompileDb;
use opcode_refactor::engine::{Engine, EngineConfig};
use opcode_refactor::guard::Guard;
use opcode_refactor::plan::{Buffers, Confidence, RefactorPlan, Source};
use opcode_refactor::rename::{EngineRename, RenameRequest, convert, engine_params};
use opcode_refactor::session::{PlanRequest, Session};
use opcode_refactor::text::Position;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct Project {
    name: String,
    url: String,
    sha256: String,
    #[serde(default)]
    cmake: Vec<String>,
    /// The files whose identifiers are renamed.
    pick: Vec<String>,
}

fn repo() -> PathBuf {
    let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    crate_dir
        .parent()
        .and_then(Path::parent)
        .unwrap_or(crate_dir)
        .to_path_buf()
}

fn out_dir() -> PathBuf {
    repo().join("target/corpus")
}

const CXX: [&str; 8] = ["c", "cc", "cpp", "cxx", "h", "hh", "hpp", "inl"];

/// A command's output; an error with its tail when it fails or times out.
async fn sh(
    bin: &Path,
    program: &str,
    args: &[&str],
    cwd: &Path,
    limit: Duration,
) -> Result<String, String> {
    let path = format!(
        "{};{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .env("PATH", path)
        .kill_on_drop(true);
    let out = tokio::time::timeout(limit, cmd.output())
        .await
        .map_err(|_| format!("{program} {}: timed out", args.join(" ")))?
        .map_err(|e| format!("{program}: {e}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if out.status.success() {
        Ok(text)
    } else {
        let tail: String = text
            .lines()
            .rev()
            .take(40)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        Err(format!("{program} {} failed:\n{tail}", args.join(" ")))
    }
}

/// The project's sources in `target/corpus/work/<name>` (fresh), its build
/// directory next to them.
async fn fetch(bin: &Path, p: &Project) -> Result<(PathBuf, PathBuf), String> {
    let archives = out_dir().join("archives");
    std::fs::create_dir_all(&archives).map_err(|e| e.to_string())?;
    let archive = archives.join(format!("{}-{}.tar.gz", p.name, &p.sha256[..12]));
    if !archive.is_file() {
        let a = archive.display().to_string();
        sh(
            bin,
            "curl",
            &["-sSfL", "-o", &a, &p.url],
            &archives,
            Duration::from_secs(600),
        )
        .await?;
    }
    let digest = format!(
        "{:x}",
        Sha256::digest(std::fs::read(&archive).map_err(|e| e.to_string())?)
    );
    if digest != p.sha256 {
        let _ = std::fs::remove_file(&archive);
        return Err(format!(
            "{}: SHA-256 {digest}, expected {}",
            p.name, p.sha256
        ));
    }
    let work = out_dir().join("work");
    let src = work.join(&p.name);
    let build = work.join(format!("{}-build", p.name));
    for d in [&src, &build] {
        if d.exists() {
            std::fs::remove_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
        }
    }
    std::fs::create_dir_all(&src).map_err(|e| e.to_string())?;
    // MSYS2's tar keeps UTF-8 file names (pugixml has one in Cyrillic);
    // Windows' own tar turns them into the ANSI code page.
    let a = archive.display().to_string().replace('\\', "/");
    let d = src.display().to_string().replace('\\', "/");
    let usr_bin = bin
        .parent()
        .and_then(Path::parent)
        .map(|m| m.join("usr").join("bin"));
    match usr_bin.filter(|u| u.join("tar.exe").is_file()) {
        Some(u) => {
            let tar = u.join("tar.exe").display().to_string();
            sh(
                &u,
                &tar,
                &[
                    "--force-local",
                    "-xzf",
                    &a,
                    "-C",
                    &d,
                    "--strip-components=1",
                ],
                &work,
                Duration::from_secs(600),
            )
            .await?;
        }
        None => {
            let tar = std::env::var("SystemRoot")
                .map(|r| format!(r"{r}\System32\tar.exe"))
                .unwrap_or_else(|_| "tar".into());
            sh(
                bin,
                &tar,
                &["-xzf", &a, "-C", &d, "--strip-components=1"],
                &work,
                Duration::from_secs(600),
            )
            .await?;
        }
    }
    Ok((src, build))
}

async fn configure(bin: &Path, p: &Project, src: &Path, build: &Path) -> Result<(), String> {
    let (s, b) = (src.display().to_string(), build.display().to_string());
    let mut args = vec![
        "-S",
        &s,
        "-B",
        &b,
        "-G",
        "Ninja",
        "-DCMAKE_BUILD_TYPE=Debug",
        "-DCMAKE_EXPORT_COMPILE_COMMANDS=ON",
        "-DCMAKE_C_COMPILER=gcc",
        "-DCMAKE_CXX_COMPILER=g++",
        // Projects that still name CMake < 3.5 as their minimum.
        "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
    ];
    args.extend(p.cmake.iter().map(String::as_str));
    sh(bin, "cmake", &args, src, Duration::from_secs(600))
        .await
        .map(|_| ())
}

/// Build, then run the tests.
async fn check(bin: &Path, build: &Path) -> Result<(), (&'static str, String)> {
    let b = build.display().to_string();
    sh(
        bin,
        "cmake",
        &["--build", &b],
        build,
        Duration::from_secs(3600),
    )
    .await
    .map_err(|e| ("build", e))?;
    sh(
        bin,
        "ctest",
        &["--test-dir", &b, "--output-on-failure", "--timeout", "600"],
        build,
        Duration::from_secs(3600),
    )
    .await
    .map_err(|e| ("test", e))?;
    Ok(())
}

/// xorshift64*: enough for picking, and the same everywhere for a seed.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

const KEYWORDS: &[&str] = &[
    "alignas",
    "alignof",
    "auto",
    "bool",
    "break",
    "case",
    "catch",
    "char",
    "class",
    "const",
    "consteval",
    "constexpr",
    "constinit",
    "const_cast",
    "continue",
    "decltype",
    "default",
    "delete",
    "do",
    "double",
    "dynamic_cast",
    "else",
    "enum",
    "explicit",
    "export",
    "extern",
    "false",
    "float",
    "for",
    "friend",
    "goto",
    "if",
    "inline",
    "int",
    "long",
    "mutable",
    "namespace",
    "new",
    "noexcept",
    "nullptr",
    "operator",
    "private",
    "protected",
    "public",
    "register",
    "reinterpret_cast",
    "return",
    "short",
    "signed",
    "sizeof",
    "static",
    "static_assert",
    "static_cast",
    "struct",
    "switch",
    "template",
    "this",
    "throw",
    "true",
    "try",
    "typedef",
    "typeid",
    "typename",
    "union",
    "unsigned",
    "using",
    "virtual",
    "void",
    "volatile",
    "while",
    "override",
    "final",
    "char8_t",
    "char16_t",
    "char32_t",
    "wchar_t",
    "restrict",
];

/// Identifiers of code (not comments, strings or preprocessor lines) that
/// could be the project's own: no keywords, no macros (all capitals), no
/// reserved names, at least three characters.
fn identifiers(text: &str) -> Vec<(usize, String)> {
    let b = text.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    let mut line_start = true;
    while i < b.len() {
        let c = b[i];
        if line_start && (c == b' ' || c == b'\t') {
            i += 1;
            continue;
        }
        if line_start && c == b'#' {
            // A preprocessor line, with its continuations.
            while i < b.len() && !(b[i] == b'\n' && b[i - 1] != b'\\') {
                i += 1;
            }
            continue;
        }
        line_start = c == b'\n';
        if c == b'/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
        } else if c == b'/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i += 2;
        } else if c == b'"' || c == b'\'' {
            i += 1;
            while i < b.len() && b[i] != c && b[i] != b'\n' {
                if b[i] == b'\\' {
                    i += 1;
                }
                i += 1;
            }
            i += 1;
        } else if c.is_ascii_alphabetic() || c == b'_' {
            let start = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
                i += 1;
            }
            let word = &text[start..i];
            let digit_before = start > 0 && b[start - 1].is_ascii_digit();
            if word.len() >= 3
                && !digit_before
                && !word.starts_with('_')
                && word.chars().any(|c| c.is_ascii_lowercase())
                && !KEYWORDS.contains(&word)
            {
                out.push((start, word.to_string()));
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Every C/C++ file of the tree (relative path → text).
fn sources(root: &Path) -> BTreeMap<PathBuf, String> {
    let mut out = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in rd.filter_map(|e| e.ok()) {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p
                .extension()
                .and_then(|x| x.to_str())
                .is_some_and(|x| CXX.contains(&x.to_ascii_lowercase().as_str()))
                && let Ok(t) = std::fs::read_to_string(&p)
            {
                out.insert(p, t);
            }
        }
    }
    out
}

fn position(text: &str, offset: usize) -> Position {
    let line_start = text[..offset].rfind('\n').map_or(0, |i| i + 1);
    Position {
        line: text[..offset].matches('\n').count() as u32,
        character: text[line_start..offset].encode_utf16().count() as u32,
    }
}

/// The parameters of rename/plan for the identifier at `pos`.
fn rename_params(
    dbs: &[CompileDb],
    file: &Path,
    pos: Position,
    new_name: &str,
    files: Vec<PathBuf>,
) -> Result<Value, String> {
    let none = BTreeMap::new();
    let req = RenameRequest {
        file: file.to_path_buf(),
        position: pos,
        new_name: new_name.to_string(),
        files,
        overloads: false,
        comments: false,
        strings: false,
    };
    engine_params(&req, &Buffers(&none), &[], dbs, None)
}

/// The engine's plan (`method`, answered like rename/plan) in the session.
async fn plan(
    engine: &Engine,
    session: &mut Session,
    method: &str,
    kind: &str,
    params: Value,
) -> Result<RefactorPlan, String> {
    let none = BTreeMap::new();
    let answer = engine
        .request(method, params)
        .await
        .map_err(|e| format!("engine: {e}"))?;
    let r: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let c = convert(&r, &Buffers(&none))?;
    let plan = session.plan_workspace_edit(
        PlanRequest {
            kind: kind.into(),
            title: format!("{kind} {}", r.symbol.name),
            source: Source::Engine,
            params: json!({}),
            steps: vec![],
            atomic: true,
            warnings: c.warnings,
            blockers: c.blockers,
        },
        &c.edit,
        &none,
    )?;
    session.mark(plan.id, &c.marks);
    session
        .set_checked(
            plan.id,
            if c.parsed {
                Ok(c.new_errors)
            } else {
                Err("a translation unit did not parse".into())
            },
        )
        .ok_or_else(|| "the plan is gone".to_string())
}

struct Tally {
    renamed: usize,
    extracted: usize,
    changed: usize,
    skipped: usize,
    failures: Vec<String>,
}

/// One to three statements in a row, at one indent inside a block: the
/// selection of an extract function (the engine refuses the rest). Each is
/// a line ending in `;` that does not leave the block or declare a type.
fn statements(text: &str, rng: &mut Rng) -> Option<(usize, usize)> {
    let mut lines = vec![]; // (start of its code, end after `;`, indent)
    let mut pos = 0;
    for line in text.split_inclusive('\n') {
        let body = line.trim_end();
        let code = body.trim_start();
        let indent = body.len() - code.len();
        let plain = indent > 0
            && code.ends_with(';')
            && !code.contains("//")
            && !code.contains("/*")
            && ![
                "return",
                "break",
                "continue",
                "goto",
                "case",
                "default",
                "typedef",
                "using",
                "#",
                "}",
                "{",
                "else",
                "static",
                "struct",
                "enum",
                "class",
                "public",
                "private",
                "protected",
            ]
            .iter()
            .any(|k| code.starts_with(k))
            && code.matches('(').count() == code.matches(')').count()
            && code.matches('{').count() == code.matches('}').count();
        if plain {
            let start = pos + indent;
            lines.push((start, pos + body.len(), indent));
        } else {
            lines.push((0, 0, usize::MAX));
        }
        pos += line.len();
    }
    let candidates: Vec<usize> = (0..lines.len())
        .filter(|&i| lines[i].2 != usize::MAX)
        .collect();
    if candidates.is_empty() {
        return None;
    }
    let first = candidates[rng.below(candidates.len())];
    let want = 1 + rng.below(3);
    let mut last = first;
    while last + 1 < lines.len() && last + 1 - first < want && lines[last + 1].2 == lines[first].2 {
        last += 1;
    }
    Some((lines[first].0, lines[last].1))
}

/// An identifier followed by `(`: a function's name, maybe.
fn calls(text: &str) -> Vec<(usize, String)> {
    identifiers(text)
        .into_iter()
        .filter(|(o, w)| text[o + w.len()..].trim_start().starts_with('('))
        .collect()
}

async fn run_project(
    engine: &Engine,
    bin: &Path,
    p: &Project,
    seed: u64,
    renames: usize,
) -> Result<Tally, String> {
    eprintln!("corpus {}: fetching", p.name);
    let (src, build) = fetch(bin, p).await?;
    eprintln!(
        "corpus {}: configuring, building and testing the baseline",
        p.name
    );
    configure(bin, p, &src, &build).await?;
    check(bin, &build)
        .await
        .map_err(|(stage, e)| format!("{}: the baseline fails ({stage}):\n{e}", p.name))?;
    let dbs = vec![CompileDb {
        config: "debug".into(),
        path: build.join("compile_commands.json"),
    }];
    engine
        .request(
            "compileDatabases/load",
            json!({"databases": dbs.iter().map(|d| json!({"config": d.config, "path": d.path})).collect::<Vec<_>>()}),
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut session = Session::new(Guard {
        root: Some(src.clone()),
        protected: vec![bin.parent().unwrap_or(bin).to_path_buf()],
        excluded: vec![],
    });
    let none = BTreeMap::new();
    let mut rng = Rng(seed
        ^ (p.name.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
            (h ^ b as u64).wrapping_mul(0x100_0000_01b3)
        }))
        | 1);
    let mut tally = Tally {
        renamed: 0,
        extracted: 0,
        changed: 0,
        skipped: 0,
        failures: vec![],
    };
    let failures_dir = out_dir().join("failures");
    let mut attempts = 0;
    let kinds: Vec<String> = std::env::var("OPCODE_CORPUS_KINDS")
        .unwrap_or_else(|_| "rename,extract,signature".into())
        .split(',')
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .collect();
    let configs: Vec<&String> = dbs.iter().map(|d| &d.config).collect();
    let mentioning = |name: &str| -> Vec<PathBuf> {
        sources(&src)
            .into_iter()
            .filter(|(_, t)| t.contains(name))
            .map(|(f, _)| f)
            .collect()
    };
    while tally.renamed + tally.extracted + tally.changed + tally.failures.len() < renames
        && attempts < renames * 25
    {
        attempts += 1;
        let kind = kinds[rng.below(kinds.len())].clone();
        let rel = &p.pick[rng.below(p.pick.len())];
        let file = src.join(rel);
        let text =
            std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        // What to do, where: (description, method, plan kind, params).
        let job: Option<(String, Position, &str, &str, Value)> = match kind.as_str() {
            "rename" => {
                let ids = identifiers(&text);
                if ids.is_empty() {
                    continue;
                }
                let (offset, name) = ids[rng.below(ids.len())].clone();
                let new_name = format!("{name}_rn{attempts}");
                let pos = position(&text, offset);
                rename_params(&dbs, &file, pos, &new_name, mentioning(&name))
                    .ok()
                    .map(|params| (format!("{name} → {new_name}"), pos, "rename/plan", "rename", params))
            }
            "extract" => statements(&text, &mut rng).map(|(b, e)| {
                let name = format!("corpus_fn{attempts}");
                let what = text[b..e].lines().next().unwrap_or("").trim().to_string();
                (
                    format!("`{what}`… → {name}"),
                    position(&text, b),
                    "extract/function",
                    "extractFunction",
                    json!({"file": file, "offset": b, "length": e - b, "newName": name, "configs": configs}),
                )
            }),
            "signature" => {
                let ids = calls(&text);
                if ids.is_empty() {
                    continue;
                }
                let (offset, name) = ids[rng.below(ids.len())].clone();
                let files = mentioning(&name);
                let at = json!({"file": file, "offset": offset, "configs": configs, "files": files});
                match engine.request("signature/describe", at.clone()).await {
                    Ok(d) if d["variadic"] != true => {
                        let c = d["language"] == "c";
                        let mut ps: Vec<Value> = d["parameters"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default()
                            .iter()
                            .enumerate()
                            .map(|(i, q)| {
                                let mut o = json!({"from": i, "name": q["name"], "type": q["type"]});
                                if q["default"].as_str().is_some_and(|d| !d.is_empty()) {
                                    o["default"] = q["default"].clone();
                                }
                                o
                            })
                            .collect();
                        let added = format!("corpus_p{attempts}");
                        ps.push(if c {
                            json!({"name": added, "type": "int", "value": {"kind": "literal", "text": "0"}})
                        } else {
                            json!({"name": added, "type": "int", "default": "0", "value": {"kind": "default"}})
                        });
                        let mut params = at;
                        params["parameters"] = json!(ps);
                        Some((
                            format!("{name}(…, int {added})"),
                            position(&text, offset),
                            "signature/plan",
                            "signature",
                            params,
                        ))
                    }
                    _ => None,
                }
            }
            other => return Err(format!("unknown OPCODE_CORPUS_KINDS entry '{other}'")),
        };
        let Some((what, pos, method, plan_kind, params)) = job else {
            tally.skipped += 1;
            continue;
        };
        let planned = match plan(engine, &mut session, method, plan_kind, params).await {
            Ok(pl) => pl,
            Err(e) => {
                eprintln!(
                    "corpus {}: {kind} {what} in {rel}: not planned ({})",
                    p.name,
                    e.lines().next().unwrap_or("")
                );
                tally.skipped += 1;
                continue;
            }
        };
        // Only what the engine calls Safe, as the app applies it at once.
        if !matches!(planned.confidence, Confidence::Safe)
            || !planned.blockers.is_empty()
            || !planned.optional.is_empty()
        {
            tally.skipped += 1;
            continue;
        }
        session
            .apply(planned.id, &none)
            .map_err(|e| format!("{}: applying {kind} {what}: {e:?}", p.name))?;
        eprintln!(
            "corpus {}: {kind} {what} ({rel}:{}), checking",
            p.name,
            pos.line + 1
        );
        match check(bin, &build).await {
            Ok(()) => match kind.as_str() {
                "rename" => tally.renamed += 1,
                "extract" => tally.extracted += 1,
                _ => tally.changed += 1,
            },
            Err((stage, output)) => {
                std::fs::create_dir_all(&failures_dir).map_err(|e| e.to_string())?;
                let record = json!({
                    "project": p.name, "url": p.url, "seed": seed, "attempt": attempts,
                    "kind": kind, "what": what,
                    "file": rel, "line": pos.line + 1, "character": pos.character,
                    "stage": stage, "output": output,
                    "files": planned.files,
                });
                let path = failures_dir.join(format!("{}-{seed}-{attempts}.json", p.name));
                std::fs::write(&path, serde_json::to_string_pretty(&record).unwrap())
                    .map_err(|e| e.to_string())?;
                tally.failures.push(format!(
                    "{kind} {what} at {rel}:{} breaks the {stage}: {}",
                    pos.line + 1,
                    path.display()
                ));
                session
                    .undo(&none)
                    .map_err(|e| format!("{}: undoing {kind} {what}: {e:?}", p.name))?;
                // Back to a tree that builds.
                check(bin, &build).await.map_err(|(stage, e)| {
                    format!("{}: after undoing, the {stage} still fails:\n{e}", p.name)
                })?;
            }
        }
    }
    Ok(tally)
}

#[tokio::test(flavor = "multi_thread")]
async fn corpus() {
    if std::env::var_os("OPCODE_CORPUS").is_none() {
        eprintln!("corpus skipped: set OPCODE_CORPUS=1");
        return;
    }
    let bin = std::env::var_os("OPCODE_MSYS2_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\msys64\ucrt64\bin"));
    for tool in ["gcc.exe", "g++.exe", "cmake.exe", "ctest.exe", "ninja.exe"] {
        assert!(
            bin.join(tool).is_file(),
            "{tool} not found in {}",
            bin.display()
        );
    }
    let exe = std::env::var_os("OPCODE_REFACTORD")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo().join("target/refactord-testing/opcode-refactord.exe"));
    assert!(exe.is_file(), "{} is not built", exe.display());
    let manifest = repo().join("tests/refactor/corpus/corpus.json");
    let projects: Vec<Project> =
        serde_json::from_str(&std::fs::read_to_string(&manifest).expect("corpus.json"))
            .expect("corpus.json");
    let only = std::env::var("OPCODE_CORPUS_PROJECT").ok();
    let renames: usize = std::env::var("OPCODE_CORPUS_RENAMES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5);
    let seed: u64 = std::env::var("OPCODE_CORPUS_SEED")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() / 86_400)
                .unwrap_or(1)
        });
    eprintln!(
        "corpus: seed {seed} (OPCODE_CORPUS_SEED={seed} repeats this run), {renames} refactorings per project"
    );
    let engine = Engine::new(EngineConfig::new(exe));
    let mut problems = vec![];
    for p in projects
        .iter()
        .filter(|p| only.as_deref().is_none_or(|o| o == p.name))
    {
        match run_project(&engine, &bin, p, seed, renames).await {
            Ok(t) => {
                eprintln!(
                    "corpus {}: {} renamed, {} extracted, {} signatures changed, {} skipped, {} failed",
                    p.name,
                    t.renamed,
                    t.extracted,
                    t.changed,
                    t.skipped,
                    t.failures.len()
                );
                problems.extend(t.failures.into_iter().map(|f| format!("{}: {f}", p.name)));
            }
            Err(e) => problems.push(e),
        }
    }
    engine.shutdown().await;
    assert!(
        problems.is_empty(),
        "corpus failures (seed {seed}):\n{}",
        problems.join("\n")
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifiers_skip_comments_strings_macros_and_keywords() {
        let text = "#include <x.h>\n#define MAX 3 \\\n  more\n// note here\nint count_items(const char *s) {\n  return strlen(\"text here\") + MAX + _hidden + abc;\n}\n";
        let ids: Vec<String> = identifiers(text).into_iter().map(|(_, w)| w).collect();
        assert_eq!(ids, ["count_items", "strlen", "abc"]);
        let (o, _) = identifiers(text)[0];
        assert_eq!(&text[o..o + 11], "count_items");
        assert_eq!(
            position(text, o),
            Position {
                line: 4,
                character: 4
            }
        );
    }

    #[test]
    fn statements_are_lines_of_one_block_and_calls_are_followed_by_parens() {
        let text = "int f(int a) {\n  int b = a + 1;\n  b *= 2;\n  return b;\n}\n";
        let mut rng = Rng(7);
        for _ in 0..20 {
            let (b, e) = statements(text, &mut rng).unwrap();
            let sel = &text[b..e];
            assert!(sel.starts_with("int b") || sel.starts_with("b *="), "{sel}");
            assert!(sel.ends_with(';') && !sel.contains("return"), "{sel}");
        }
        let names: Vec<String> = calls("int first(int a) { return second (a) + third; }\n")
            .into_iter()
            .map(|(_, w)| w)
            .collect();
        assert_eq!(names, ["first", "second"]);
    }

    #[test]
    fn the_rng_repeats_for_a_seed() {
        let a: Vec<u64> = (0..3)
            .map({
                let mut r = Rng(42);
                move |_| r.next()
            })
            .collect();
        let b: Vec<u64> = (0..3)
            .map({
                let mut r = Rng(42);
                move |_| r.next()
            })
            .collect();
        assert_eq!(a, b);
        assert_ne!(a[0], a[1]);
    }
}
