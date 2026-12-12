//! Golden cases for the engine's own refactorings (`"refactoring":
//! "engine.rename"` or `"engine.renameFile"`): the real `opcode-refactord`
//! plans the change over every configuration of the case, `opcode-refactor`
//! turns it into a plan, and the case checks the plan's warnings and blockers,
//! then applies, undoes, redoes, renames back (round trip) and compiles both
//! trees in every configuration.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use opcode_refactor::compiledb::CompileDb;
use opcode_refactor::engine::{Engine, EngineConfig};
use opcode_refactor::filerename::{EngineIncludes, cmake_edits, convert_file_rename};
use opcode_refactor::guard::Guard;
use opcode_refactor::plan::{Buffers, RefactorPlan, Source};
use opcode_refactor::rename::{EngineRename, RenameRequest, convert, engine_params};
use opcode_refactor::session::{PlanRequest, Session};
use opcode_refactor::text::Position;
use serde_json::{Value, json};

use super::{Params, build_and_run, diff, find, read_tree, write_tree};

/// The engine to test: `OPCODE_REFACTORD`, else the testing build. `None`
/// skips engine cases (unless `OPCODE_REFACTORD_REQUIRED=1`).
pub fn exe() -> Option<PathBuf> {
    let p = std::env::var_os("OPCODE_REFACTORD")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../target/refactord-testing/opcode-refactord.exe")
        });
    if p.is_file() {
        return Some(p);
    }
    assert!(
        std::env::var_os("OPCODE_REFACTORD_REQUIRED").is_none(),
        "{} is not built",
        p.display()
    );
    None
}

static ENGINE: OnceLock<Engine> = OnceLock::new();

fn engine(exe: &Path) -> &'static Engine {
    ENGINE.get_or_init(|| {
        let mut cfg = EngineConfig::new(exe.to_path_buf());
        // With the toolchain on PATH, as the app starts it: GCC answers the
        // engine's questions only then.
        let path = std::env::var("PATH").unwrap_or_default();
        if let Some(bin) = super::tools() {
            cfg.spec.env = vec![("PATH".into(), format!("{};{path}", bin.display()))];
        }
        Engine::new(cfg)
    })
}

/// Stop the engine, or the runtime waits for its pipes forever.
pub async fn shutdown() {
    if let Some(e) = ENGINE.get() {
        e.shutdown().await;
    }
}

const HEADERS: [&str; 7] = [".c", ".cc", ".cpp", ".cxx", ".h", ".hpp", ".inl"];

/// One compile database per configuration, under `build/<config>/`.
fn databases(
    work: &Path,
    bin: &Path,
    p: &Params,
    input: &BTreeMap<String, String>,
) -> Vec<CompileDb> {
    let std0 = &p.standards[0];
    p.configs()
        .iter()
        .map(|c| {
            let dir = work.join("build").join(&c.name);
            std::fs::create_dir_all(&dir).unwrap();
            let entries: Vec<_> = super::sources(input)
                .iter()
                .map(|f| {
                    let cc = if f.ends_with(".c") {
                        "gcc.exe"
                    } else {
                        "g++.exe"
                    };
                    let mut args = vec![bin.join(cc).display().to_string(), format!("-std={std0}")];
                    args.extend(c.defines.iter().map(|d| format!("-D{d}")));
                    args.extend(p.include_dirs.iter().map(|d| format!("-I{d}")));
                    args.extend(["-c".to_string(), f.clone()]);
                    json!({"directory": work, "file": work.join(f), "arguments": args})
                })
                .collect();
            let path = dir.join("compile_commands.json");
            std::fs::write(&path, serde_json::to_string_pretty(&entries).unwrap()).unwrap();
            CompileDb {
                config: c.name.clone(),
                path,
            }
        })
        .collect()
}

async fn plan_rename(
    session: &mut Session,
    work: &Path,
    dbs: &[CompileDb],
    p: &Params,
    file: &Path,
    position: Position,
    new_name: &str,
) -> Result<RefactorPlan, String> {
    let e = engine(&exe().expect("checked by the caller"));
    e.request(
        "compileDatabases/load",
        json!({"databases": dbs.iter().map(|d| json!({"config": d.config, "path": d.path})).collect::<Vec<_>>()}),
    )
    .await
    .map_err(|e| e.to_string())?;
    let files: Vec<PathBuf> = read_tree(work)
        .keys()
        .filter(|k| !k.starts_with("build/") && HEADERS.iter().any(|x| k.ends_with(x)))
        .map(|k| work.join(k))
        .collect();
    let req = RenameRequest {
        file: file.to_path_buf(),
        position,
        new_name: new_name.to_string(),
        files,
        overloads: p.overloads,
        comments: p.comments,
        strings: p.strings,
    };
    let none = BTreeMap::new();
    let params = engine_params(&req, &Buffers(&none), &[], dbs, None)?;
    let deletes = p.refactoring == "engine.delete";
    let answer = e
        .request(
            if deletes {
                "delete/plan"
            } else {
                "rename/plan"
            },
            params,
        )
        .await
        .map_err(|e| format!("engine: {e}"))?;
    let r: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let c = convert(&r, &Buffers(&none))?;
    let plan = session.plan_workspace_edit(
        PlanRequest {
            kind: if deletes { "delete" } else { "rename" }.into(),
            title: if deletes {
                format!("Delete {}", r.symbol.name)
            } else {
                format!("Rename {} to {}", r.symbol.name, r.symbol.new_name)
            },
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
    let plan = session
        .set_checked(
            plan.id,
            if c.parsed {
                Ok(c.new_errors)
            } else {
                Err("a translation unit did not parse".into())
            },
        )
        .expect("plan exists");
    Ok(if p.select_optional {
        session.select(plan.id, None).expect("plan exists")
    } else {
        plan
    })
}

/// Extract the selection (`select`, occurrence `nth`) to a variable or a
/// function, or inline the variable at the cursor (`cursor`, `nth`).
async fn plan_ast(
    session: &mut Session,
    work: &Path,
    dbs: &[CompileDb],
    p: &Params,
    file: &Path,
    text: &str,
) -> Result<RefactorPlan, String> {
    let e = engine(&exe().expect("checked by the caller"));
    e.request(
        "compileDatabases/load",
        json!({"databases": dbs.iter().map(|d| json!({"config": d.config, "path": d.path})).collect::<Vec<_>>()}),
    )
    .await
    .map_err(|e| e.to_string())?;
    let configs: Vec<&String> = dbs.iter().map(|c| &c.config).collect();
    let candidates: Vec<PathBuf> = read_tree(work)
        .keys()
        .filter(|k| !k.starts_with("build/") && HEADERS.iter().any(|x| k.ends_with(x)))
        .map(|k| work.join(k))
        .collect();
    let (method, kind, params) = if p.refactoring == "engine.createMatching" {
        let target = work.join(
            p.new_path
                .as_deref()
                .ok_or("newPath (the target) is required")?,
        );
        (
            "files/createMatching",
            "create",
            json!({"file": file, "target": target, "configs": configs, "files": candidates}),
        )
    } else if p.refactoring == "engine.changeSignature"
        || p.refactoring == "engine.encapsulateField"
        || p.refactoring == "engine.classes"
        || p.refactoring == "engine.introduceConstant"
        || p.refactoring == "engine.macroToConstant"
        || p.refactoring == "engine.macroToFunction"
        || p.refactoring == "engine.fileLocal"
        || p.refactoring == "engine.opaque"
    {
        let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
        let (offset, _) = text
            .match_indices(cursor)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{cursor}' (occurrence {}) not found", p.nth))?;
        let mut params = p
            .signature
            .clone()
            .ok_or("signature (the new signature) is required")?;
        let o = params
            .as_object_mut()
            .ok_or("signature must be an object")?;
        o.insert("file".into(), json!(file));
        o.insert("offset".into(), json!(offset));
        o.insert("configs".into(), json!(configs));
        o.insert("files".into(), json!(candidates));
        if p.refactoring == "engine.encapsulateField" {
            ("field/encapsulate", "encapsulateField", params)
        } else if p.refactoring == "engine.classes" {
            ("class/plan", "class", params)
        } else if p.refactoring == "engine.introduceConstant" {
            ("constant/introduce", "constant", params)
        } else if p.refactoring == "engine.macroToConstant" {
            ("macro/toConstant", "macro", params)
        } else if p.refactoring == "engine.macroToFunction" {
            ("macro/toFunction", "macro", params)
        } else if p.refactoring == "engine.fileLocal" {
            ("linkage/plan", "linkage", params)
        } else if p.refactoring == "engine.opaque" {
            ("struct/opaque", "struct", params)
        } else {
            ("signature/plan", "signature", params)
        }
    } else if p.refactoring == "engine.moveToNamespace" {
        let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
        let (offset, _) = text
            .match_indices(cursor)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{cursor}' (occurrence {}) not found", p.nth))?;
        (
            "move/namespace",
            "move",
            json!({
                "file": file,
                "offset": offset,
                "namespace": p.new_name.as_deref().ok_or("newName (the namespace) is required")?,
                "configs": configs,
                "files": candidates,
            }),
        )
    } else if p.refactoring == "engine.moveToFile" {
        let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
        let (offset, _) = text
            .match_indices(cursor)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{cursor}' (occurrence {}) not found", p.nth))?;
        let target = work.join(
            p.new_path
                .as_deref()
                .ok_or("newPath (the target) is required")?,
        );
        // The sources: the same stem, .cpp.
        let origin_source = file.with_extension("cpp");
        (
            "move/file",
            "move",
            json!({
                "file": file,
                "offset": offset,
                "target": target,
                "originSource": if origin_source.exists() { Some(origin_source) } else { None },
                "targetSource": target.with_extension("cpp"),
                "configs": configs,
                "files": candidates,
            }),
        )
    } else if p.refactoring.starts_with("engine.moveTo") {
        let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
        let (offset, _) = text
            .match_indices(cursor)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{cursor}' (occurrence {}) not found", p.nth))?;
        let target = work.join(
            p.new_path
                .as_deref()
                .ok_or("newPath (the target) is required")?,
        );
        (
            "move/definition",
            "move",
            json!({
                "file": file,
                "offset": offset,
                "to": if p.refactoring == "engine.moveToSource" { "source" } else { "header" },
                "target": target,
                "configs": configs,
                "files": candidates,
            }),
        )
    } else if p.refactoring == "engine.inline" {
        let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
        let (offset, _) = text
            .match_indices(cursor)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{cursor}' (occurrence {}) not found", p.nth))?;
        (
            "inline/plan",
            "inline",
            json!({
                "file": file,
                "offset": offset,
                "all": p.all,
                "configs": configs,
                // Every file of the case is a candidate (type aliases).
                "files": candidates,
            }),
        )
    } else {
        let select = p.select.as_deref().ok_or("select is required")?;
        let (offset, _) = text
            .match_indices(select)
            .nth(p.nth - 1)
            .ok_or_else(|| format!("'{select}' (occurrence {}) not found", p.nth))?;
        let function = p.refactoring == "engine.extractFunction";
        (
            if function {
                "extract/function"
            } else {
                "extract/variable"
            },
            if function {
                "extractFunction"
            } else {
                "extractVariable"
            },
            json!({
                "file": file,
                "offset": offset,
                "length": select.len(),
                "newName": p.new_name.as_deref().ok_or("newName is required")?,
                "configs": configs,
            }),
        )
    };
    let answer = e
        .request(method, params)
        .await
        .map_err(|e| format!("engine: {e}"))?;
    let r: EngineRename = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let none = BTreeMap::new();
    let c = convert(&r, &Buffers(&none))?;
    let plan = session.plan_workspace_edit(
        PlanRequest {
            kind: kind.into(),
            title: format!("{kind} '{}'", r.symbol.name),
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
    let plan = session
        .set_checked(
            plan.id,
            if c.parsed {
                Ok(c.new_errors)
            } else {
                Err("a translation unit did not parse".into())
            },
        )
        .expect("plan exists");
    Ok(if p.select_optional {
        session.select(plan.id, None).expect("plan exists")
    } else {
        plan
    })
}

/// Rename (move) the file `from` to `to`, fixing includes and CMake lists.
async fn plan_file_rename(
    session: &mut Session,
    work: &Path,
    dbs: &[CompileDb],
    p: &Params,
    from: &Path,
    to: &Path,
) -> Result<RefactorPlan, String> {
    let e = engine(&exe().expect("checked by the caller"));
    e.request(
        "compileDatabases/load",
        json!({"databases": dbs.iter().map(|d| json!({"config": d.config, "path": d.path})).collect::<Vec<_>>()}),
    )
    .await
    .map_err(|e| e.to_string())?;
    let tree = read_tree(work);
    let files: Vec<PathBuf> = tree
        .keys()
        .filter(|k| !k.starts_with("build/") && HEADERS.iter().any(|x| k.ends_with(x)))
        .map(|k| work.join(k))
        .collect();
    let params = opcode_refactor::filerename::engine_params(from, to, &files, &[], dbs, None);
    let answer = e
        .request("includes/rename", params)
        .await
        .map_err(|e| format!("engine: {e}"))?;
    let r: EngineIncludes = serde_json::from_value(answer).map_err(|e| e.to_string())?;
    let cmake = tree
        .iter()
        .filter(|(k, _)| k.ends_with("CMakeLists.txt") || k.ends_with(".cmake"))
        .flat_map(|(k, t)| cmake_edits(&work.join(k), t, from, to))
        .collect();
    let none = BTreeMap::new();
    let c = convert_file_rename(r, cmake, from, to, &Buffers(&none))?;
    let plan = session.plan_workspace_edit(
        PlanRequest {
            kind: "renameFile".into(),
            title: format!("Rename {} to {}", from.display(), to.display()),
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
    let plan = session
        .set_checked(plan.id, Ok(vec![]))
        .expect("plan exists");
    Ok(if p.select_optional {
        session.select(plan.id, None).expect("plan exists")
    } else {
        plan
    })
}

fn codes(notes: &[opcode_refactor::plan::Note]) -> Vec<String> {
    let mut c: Vec<String> = notes.iter().map(|n| n.code.clone()).collect();
    c.sort();
    c.dedup();
    c
}

pub async fn run_case(dir: &Path, bin: &Path, work: &Path, p: &Params) -> Result<(), String> {
    let input = read_tree(&dir.join("input"));
    let expected_dir = dir.join("expected");
    write_tree(work, &input);
    let dbs = databases(work, bin, p, &input);
    let text = input
        .get(&p.file)
        .ok_or_else(|| format!("{} is not in input/", p.file))?;
    let file = work.join(&p.file);
    let renames_file = p.refactoring == "engine.renameFile";
    let deletes = p.refactoring == "engine.delete";
    let extracts = p.refactoring.starts_with("engine.extract")
        || p.refactoring == "engine.inline"
        || p.refactoring.starts_with("engine.moveTo")
        || p.refactoring == "engine.createMatching"
        || p.refactoring == "engine.moveToFile"
        || p.refactoring == "engine.moveToNamespace"
        || p.refactoring == "engine.changeSignature"
        || p.refactoring == "engine.encapsulateField"
        || p.refactoring == "engine.classes"
        || p.refactoring == "engine.introduceConstant"
        || p.refactoring == "engine.macroToConstant"
        || p.refactoring == "engine.macroToFunction"
        || p.refactoring == "engine.fileLocal"
        || p.refactoring == "engine.opaque";
    let (position, new_name) = if renames_file || extracts {
        (
            Position {
                line: 0,
                character: 0,
            },
            "",
        )
    } else {
        let at = find(
            text,
            p.cursor.as_deref().ok_or("cursor is required")?,
            p.nth,
            true,
        );
        (
            serde_json::from_value(at["start"].clone()).unwrap(),
            if deletes {
                ""
            } else {
                p.new_name.as_deref().ok_or("newName is required")?
            },
        )
    };
    let new_file = work.join(p.new_path.as_deref().unwrap_or_default());
    if renames_file && p.new_path.is_none() {
        return Err("engine.renameFile needs newPath".into());
    }
    let mut session = Session::new(Guard {
        root: Some(work.to_path_buf()),
        protected: vec![bin.parent().unwrap_or(bin).to_path_buf()],
        excluded: vec!["third_party".into()],
    });

    let planned = if extracts {
        plan_ast(&mut session, work, &dbs, p, &file, text).await
    } else if renames_file {
        plan_file_rename(&mut session, work, &dbs, p, &file, &new_file).await
    } else {
        plan_rename(&mut session, work, &dbs, p, &file, position, new_name).await
    };
    let plan = match planned {
        Ok(plan) => plan,
        Err(e) => {
            return match &p.expect_error {
                Some(want) if e.contains(want.as_str()) => Ok(()),
                Some(want) => Err(format!("expected an error with '{want}', got: {e}")),
                None => Err(e),
            };
        }
    };
    if let Some(want) = &p.expect_error {
        return Err(format!("expected an error with '{want}', got a plan"));
    }
    let warnings = codes(&plan.warnings);
    let blockers = codes(&plan.blockers);
    let mut want_w = p.expect_warnings.clone();
    let mut want_b = p.expect_blockers.clone();
    want_w.sort();
    want_b.sort();
    if warnings != want_w || blockers != want_b {
        return Err(format!(
            "notes differ:\n  warnings {warnings:?}, expected {want_w:?}\n  blockers {blockers:?}, expected {want_b:?}\n{}",
            plan.warnings
                .iter()
                .chain(&plan.blockers)
                .map(|n| format!("  - {}: {}", n.code, n.message))
                .collect::<Vec<_>>()
                .join("\n")
        ));
    }
    if !p.apply {
        let _ = std::fs::remove_dir_all(work);
        return Ok(());
    }

    let none = BTreeMap::new();
    session.apply(plan.id, &none).map_err(|e| e.to_string())?;
    let mut result = read_tree(work);
    result.retain(|k, _| !k.starts_with("build/"));
    if std::env::var_os("OPCODE_GOLDEN_BLESS").is_some() && !expected_dir.exists() {
        write_tree(&expected_dir, &result);
        eprintln!("blessed {}", expected_dir.display());
    }
    let expected = read_tree(&expected_dir);
    if let Some(d) = diff("result", &expected, &result) {
        return Err(d);
    }
    let source = |w: &Path| {
        let mut t = read_tree(w);
        t.retain(|k, _| !k.starts_with("build/"));
        t
    };
    session.undo(&none).map_err(|e| format!("undo: {e}"))?;
    if let Some(d) = diff("after undo", &input, &source(work)) {
        return Err(d);
    }
    session.redo(&none).map_err(|e| format!("redo: {e}"))?;
    if let Some(d) = diff("after redo", &expected, &source(work)) {
        return Err(d);
    }

    // Round trip: renaming back gives the input byte for byte.
    if renames_file && p.round_trip && plan.optional.is_empty() {
        let back = plan_file_rename(&mut session, work, &dbs, p, &new_file, &file).await?;
        if !back.blockers.is_empty() {
            return Err(format!(
                "renaming back is blocked: {}",
                back.blockers[0].message
            ));
        }
        session.apply(back.id, &none).map_err(|e| e.to_string())?;
        if let Some(d) = diff("after renaming back", &input, &source(work)) {
            return Err(d);
        }
    } else if p.round_trip && p.refactoring == "engine.changeSignature" {
        signature_back(&mut session, work, &dbs, (dir, p), &input, &none).await?;
    } else if p.round_trip
        && (p.refactoring == "engine.extractVariable" || p.refactoring == "engine.extractFunction")
    {
        // Inline the new variable or function again: the input, byte for byte.
        let mut back: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("params.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let name = p.new_name.clone().ok_or("newName is required")?;
        let now = source(work)
            .get(&p.file)
            .cloned()
            .ok_or("the file was not written")?;
        // Its declaration: the first whole-word occurrence.
        let ident = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
        let nth = now
            .match_indices(&name)
            .position(|(i, _)| {
                !ident(now[..i].chars().last()) && !ident(now[i + name.len()..].chars().next())
            })
            .ok_or("the new variable is not in the file")?;
        back["refactoring"] = json!("engine.inline");
        back["cursor"] = json!(name);
        back["nth"] = json!(nth + 1);
        back["all"] = json!(true);
        let back: Params = serde_json::from_value(back).map_err(|e| e.to_string())?;
        let plan = plan_ast(&mut session, work, &dbs, &back, &work.join(&p.file), &now).await?;
        if !plan.blockers.is_empty() {
            return Err(format!(
                "inlining back is blocked: {}",
                plan.blockers[0].message
            ));
        }
        session.apply(plan.id, &none).map_err(|e| e.to_string())?;
        if let Some(d) = diff("after inlining back", &input, &source(work)) {
            return Err(d);
        }
    } else if p.round_trip && p.refactoring == "engine.moveToSource" {
        // Move it back to the header: the input again, byte for byte.
        let mut back: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("params.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let target = p.new_path.clone().ok_or("newPath is required")?;
        back["refactoring"] = json!("engine.moveToHeader");
        back["file"] = json!(target);
        back["newPath"] = json!(p.file);
        back["nth"] = json!(1);
        let back: Params = serde_json::from_value(back).map_err(|e| e.to_string())?;
        let target_text = source(work)
            .get(&target)
            .cloned()
            .ok_or("the target was not written")?;
        let plan = plan_ast(
            &mut session,
            work,
            &dbs,
            &back,
            &work.join(&target),
            &target_text,
        )
        .await?;
        if !plan.blockers.is_empty() {
            return Err(format!(
                "moving back is blocked: {}",
                plan.blockers[0].message
            ));
        }
        session.apply(plan.id, &none).map_err(|e| e.to_string())?;
        if let Some(d) = diff("after moving back", &input, &source(work)) {
            return Err(d);
        }
    } else if p.round_trip && p.refactoring == "engine.rename" && plan.optional.is_empty() {
        let old_name = {
            let start = opcode_refactor::text::offset_of(text, &starts(text), position).unwrap();
            text[start..]
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect::<String>()
        };
        let renamed = &expected[&p.file];
        let back_at = shifted(&plan, &file, position, text, old_name.len(), new_name.len());
        let back = plan_rename(&mut session, work, &dbs, p, &file, back_at, &old_name).await?;
        if !back.blockers.is_empty() {
            return Err(format!(
                "renaming back is blocked: {}",
                back.blockers[0].message
            ));
        }
        session.apply(back.id, &none).map_err(|e| e.to_string())?;
        if let Some(d) = diff("after renaming back", &input, &source(work)) {
            return Err(d);
        }
        let _ = renamed;
    }

    // Both trees compile and behave alike in every configuration.
    let (a, b) = (
        work.with_extension("input"),
        work.with_extension("expected"),
    );
    write_tree(&a, &input);
    write_tree(&b, &expected);
    let behaviour = p.configs().iter().try_for_each(|c| {
        p.standards.iter().try_for_each(|std| {
            let flags: Vec<String> = c
                .defines
                .iter()
                .map(|d| format!("-D{d}"))
                .chain(p.include_dirs.iter().map(|d| format!("-I{d}")))
                .collect();
            let ra = build_and_run(&a, bin, std, &flags)?;
            let rb = build_and_run(&b, bin, std, &flags)?;
            if ra != rb {
                return Err(format!(
                    "behaviour differs with -std={std} ({}): input {ra:?}, expected {rb:?}",
                    c.name
                ));
            }
            Ok(())
        })
    });
    for d in [work, &a, &b] {
        let _ = std::fs::remove_dir_all(d);
    }
    match (behaviour, &p.expect_behaviour_change) {
        (r, None) => r,
        (Err(e), Some(_)) if e.starts_with("behaviour differs") => Ok(()),
        (Err(e), Some(_)) => Err(e),
        (Ok(()), Some(why)) => Err(format!(
            "both trees behave alike, but the case expects a change ({why})"
        )),
    }
}

/// The tree without the build directories.
fn source(w: &Path) -> BTreeMap<String, String> {
    let mut t = read_tree(w);
    t.retain(|k, _| !k.starts_with("build/"));
    t
}

/// Change the signature back (ADR-023 round trip): the original, as
/// signature/describe tells it from the input's text, planned at the same
/// occurrence of the function's name. Skipped when a parameter was removed:
/// its arguments cannot come back.
async fn signature_back(
    session: &mut Session,
    work: &Path,
    dbs: &[CompileDb],
    (dir, p): (&Path, &Params),
    input: &BTreeMap<String, String>,
    none: &BTreeMap<String, String>,
) -> Result<(), String> {
    let sig = p.signature.as_ref().ok_or("signature is required")?;
    if sig.get("parameterObject").is_some()
        || sig.get("toFree").is_some()
        || sig.get("toMember").is_some()
    {
        // Its inverse, inlining the parameter object, is not a refactoring.
        return Ok(());
    }
    let forward = sig["parameters"]
        .as_array()
        .ok_or("signature.parameters is required")?;
    let cursor = p.cursor.as_deref().ok_or("cursor is required")?;
    let before = input.get(&p.file).ok_or("the file is not in input/")?;
    let (offset, _) = before
        .match_indices(cursor)
        .nth(p.nth - 1)
        .ok_or("cursor not found")?;
    let configs: Vec<&String> = dbs.iter().map(|c| &c.config).collect();
    let overlays: Vec<Value> = input
        .iter()
        .map(|(k, t)| json!({"path": work.join(k), "text": t}))
        .collect();
    let files: Vec<PathBuf> = input
        .keys()
        .filter(|k| HEADERS.iter().any(|x| k.ends_with(x)))
        .map(|k| work.join(k))
        .collect();
    let e = engine(&exe().expect("checked by the caller"));
    let d = e
        .request(
            "signature/describe",
            json!({"file": work.join(&p.file), "offset": offset, "configs": configs, "files": files, "overlays": overlays}),
        )
        .await
        .map_err(|e| format!("describing the original: {e}"))?;
    let old = d["parameters"]
        .as_array()
        .ok_or("no parameters described")?;
    let mut position = vec![None; old.len()];
    for (j, q) in forward.iter().enumerate() {
        if let Some(i) = q["from"].as_u64() {
            position[i as usize] = Some(j);
        }
    }
    if position.iter().any(Option::is_none) {
        return Ok(());
    }
    let back: Vec<Value> = old
        .iter()
        .zip(&position)
        .map(|(o, j)| json!({"from": j, "name": o["name"], "type": o["type"], "default": o["default"]}))
        .collect();
    // The same occurrence of the name, counted in whole words.
    let name = d["name"].as_str().ok_or("no name described")?;
    let ident = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let words = |t: &str| -> Vec<usize> {
        t.match_indices(name)
            .map(|(i, _)| i)
            .filter(|&i| {
                !ident(t[..i].chars().last()) && !ident(t[i + name.len()..].chars().next())
            })
            .collect()
    };
    let k = words(before)
        .iter()
        .position(|&i| i <= offset && offset <= i + name.len())
        .ok_or("the cursor is not on the function's name")?;
    let now = source(work)
        .get(&p.file)
        .cloned()
        .ok_or("the file was not written")?;
    let at = *words(&now).get(k).ok_or("the name moved")?;
    let nth = now
        .match_indices(name)
        .take_while(|(i, _)| *i <= at)
        .count();
    let mut q: Value = serde_json::from_str(
        &std::fs::read_to_string(dir.join("params.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    q["cursor"] = json!(name);
    q["nth"] = json!(nth);
    q["signature"] = json!({
        "parameters": back,
        "returnType": d["returnType"],
        "const": d["const"],
        "noexcept": d["noexcept"],
        "nodiscard": d["nodiscard"],
    });
    let q: Params = serde_json::from_value(q).map_err(|e| e.to_string())?;
    let plan = plan_ast(session, work, dbs, &q, &work.join(&p.file), &now).await?;
    if !plan.blockers.is_empty() {
        return Err(format!(
            "changing it back is blocked: {}",
            plan.blockers[0].message
        ));
    }
    session.apply(plan.id, none).map_err(|e| e.to_string())?;
    if let Some(d) = diff("after changing it back", input, &source(work)) {
        return Err(d);
    }
    Ok(())
}

fn starts(text: &str) -> Vec<usize> {
    std::iter::once(0)
        .chain(text.match_indices('\n').map(|(i, _)| i + 1))
        .collect()
}

/// The cursor after the rename: earlier renamed names on its line moved it.
fn shifted(
    plan: &RefactorPlan,
    file: &Path,
    pos: Position,
    _text: &str,
    old: usize,
    new: usize,
) -> Position {
    let key = opcode_refactor::paths::key(file);
    let before = plan
        .files
        .iter()
        .filter(|f| opcode_refactor::paths::key(&f.path) == key)
        .flat_map(|f| &f.edits)
        .filter(|e| e.range.start.line == pos.line && e.range.end.character <= pos.character)
        .count() as i64;
    Position {
        line: pos.line,
        character: (pos.character as i64 + before * (new as i64 - old as i64)) as u32,
    }
}
