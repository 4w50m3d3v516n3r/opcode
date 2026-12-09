//! Rename through the engine (ADR-019): the `rename/plan` request and the
//! plan made from its answer.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::compiledb::CompileDb;
use crate::paths::{key, path_to_uri};
use crate::plan::{BaseReader, Note, position_of};
use crate::session::EditMark;
use crate::text::{Position, Range, offset_of};

/// What the user asked for.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameRequest {
    pub file: PathBuf,
    pub position: Position,
    pub new_name: String,
    /// Candidate files (clangd's references and the word search).
    #[serde(default)]
    pub files: Vec<PathBuf>,
    #[serde(default)]
    pub overloads: bool,
    #[serde(default)]
    pub comments: bool,
    #[serde(default)]
    pub strings: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineEdit {
    pub path: PathBuf,
    pub offset: usize,
    pub length: usize,
    pub new_text: String,
    pub kind: String,
    pub selected: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineNote {
    pub code: String,
    pub severity: String,
    pub message: String,
    #[serde(default)]
    pub path: Option<PathBuf>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSymbol {
    pub name: String,
    pub new_name: String,
    pub kind: String,
    #[serde(default)]
    pub declarations: Vec<PathBuf>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineParse {
    pub config: String,
    pub file: PathBuf,
    pub ok: bool,
    pub errors: u32,
}

/// The answer of `rename/plan`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineRename {
    pub symbol: EngineSymbol,
    pub edits: Vec<EngineEdit>,
    pub notes: Vec<EngineNote>,
    pub parses: Vec<EngineParse>,
    /// Files the plan creates (move, create matching file); their edits
    /// insert the whole text at offset 0.
    #[serde(default)]
    pub creates: Vec<PathBuf>,
}

/// The params of `rename/plan`: the cursor as a byte offset into the text the
/// engine sees (the buffer when the file is open), and every open buffer as
/// an overlay. Without configurations the engine parses with `driver` (the
/// toolchain's g++).
pub fn engine_params(
    req: &RenameRequest,
    base: &dyn BaseReader,
    overlays: &[(PathBuf, String)],
    configs: &[CompileDb],
    driver: Option<&Path>,
) -> Result<Value, String> {
    let (text, _) = base.read(&req.file);
    let text = text.ok_or_else(|| format!("cannot read {}", req.file.display()))?;
    let starts = line_starts(&text);
    let offset = offset_of(&text, &starts, req.position).map_err(|e| e.to_string())?;
    Ok(json!({
        "file": req.file,
        "offset": offset,
        "newName": req.new_name,
        "files": req.files,
        "configs": configs.iter().map(|c| &c.config).collect::<Vec<_>>(),
        "overloads": req.overloads,
        "comments": req.comments,
        "strings": req.strings,
        "driver": driver,
        "overlays": overlays.iter().map(|(p, t)| json!({"path": p, "text": t})).collect::<Vec<_>>(),
    }))
}

/// The params of `extract/variable`: the selection `range` of `file` as a
/// byte offset and length into the text the engine sees.
pub fn extract_params(
    file: &Path,
    range: Range,
    new_name: &str,
    base: &dyn BaseReader,
    overlays: &[(PathBuf, String)],
    configs: &[CompileDb],
    driver: Option<&Path>,
) -> Result<Value, String> {
    let (text, _) = base.read(file);
    let text = text.ok_or_else(|| format!("cannot read {}", file.display()))?;
    let starts = line_starts(&text);
    let start = offset_of(&text, &starts, range.start).map_err(|e| e.to_string())?;
    let end = offset_of(&text, &starts, range.end).map_err(|e| e.to_string())?;
    Ok(json!({
        "file": file,
        "offset": start.min(end),
        "length": start.abs_diff(end),
        "newName": new_name,
        "configs": configs.iter().map(|c| &c.config).collect::<Vec<_>>(),
        "driver": driver,
        "overlays": overlays.iter().map(|(p, t)| json!({"path": p, "text": t})).collect::<Vec<_>>(),
    }))
}

/// The identifier at (or just before) `position` in `file`.
pub fn name_at(base: &dyn BaseReader, file: &Path, position: Position) -> Option<String> {
    let (text, _) = base.read(file);
    let text = text?;
    let offset = offset_of(&text, &line_starts(&text), position).ok()?;
    let ident = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let start = text[..offset]
        .char_indices()
        .rev()
        .take_while(|(_, c)| ident(*c))
        .last()
        .map_or(offset, |(i, _)| i);
    let end = text[offset..]
        .char_indices()
        .find(|(_, c)| !ident(*c))
        .map_or(text.len(), |(i, _)| offset + i);
    let name = &text[start..end];
    (!name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit())).then(|| name.to_string())
}

fn line_starts(text: &str) -> Vec<usize> {
    std::iter::once(0)
        .chain(text.match_indices('\n').map(|(i, _)| i + 1))
        .collect()
}

/// What the preview shows next to a flagged edit.
fn label(kind: &str) -> Option<&'static str> {
    match kind {
        "macroArg" => Some("in a macro argument"),
        "macroBody" => Some("in a macro body"),
        "inactive" => Some("in an inactive #if branch"),
        "unresolved" => Some("unresolved (template?)"),
        "macroDefinition" => Some("in an unexpanded macro"),
        "comment" => Some("in a comment"),
        "string" => Some("in a string"),
        "occurrence" => Some("another occurrence"),
        _ => None,
    }
}

/// The plan's inputs: an LSP workspace edit with every edit (byte offsets
/// turned into UTF-16 positions), the marks for flagged and unselected
/// edits, and the warnings and blockers.
#[derive(Debug)]
pub struct Converted {
    pub edit: Value,
    pub marks: Vec<EditMark>,
    pub warnings: Vec<Note>,
    pub blockers: Vec<Note>,
    /// Errors the renamed text adds (the parse check's result).
    pub new_errors: Vec<Note>,
    /// Every translation unit parsed.
    pub parsed: bool,
}

pub fn convert(r: &EngineRename, base: &dyn BaseReader) -> Result<Converted, String> {
    let mut by_file: BTreeMap<String, (PathBuf, Vec<&EngineEdit>)> = BTreeMap::new();
    for e in &r.edits {
        by_file
            .entry(key(&e.path))
            .or_insert_with(|| (e.path.clone(), vec![]))
            .1
            .push(e);
    }
    let mut changes = serde_json::Map::new();
    let mut document_changes = vec![];
    let mut marks = vec![];
    let created: Vec<String> = r.creates.iter().map(|p| key(p)).collect();
    for (k, (path, edits)) in by_file {
        if created.contains(&k) {
            // A new file: created, then its text inserted.
            if base.read(&path).0.is_some() {
                return Err(format!("{} already exists", path.display()));
            }
            let text: String = edits.iter().map(|e| e.new_text.as_str()).collect();
            let at = Position {
                line: 0,
                character: 0,
            };
            document_changes.push(json!({"kind": "create", "uri": path_to_uri(&path)}));
            document_changes.push(json!({
                "textDocument": {"uri": path_to_uri(&path), "version": null},
                "edits": [{"range": Range { start: at, end: at }, "newText": text}],
            }));
            continue;
        }
        let (text, _) = base.read(&path);
        let text = text.ok_or_else(|| format!("cannot read {}", path.display()))?;
        let mut list = vec![];
        for e in edits {
            let end = e.offset + e.length;
            if end > text.len() || !text.is_char_boundary(e.offset) || !text.is_char_boundary(end) {
                return Err(format!(
                    "{} changed while it was being renamed; run the rename again",
                    path.display()
                ));
            }
            let range = Range {
                start: position_of(&text, e.offset),
                end: position_of(&text, end),
            };
            list.push(json!({"range": range, "newText": e.new_text}));
            let lbl = label(&e.kind);
            if lbl.is_some() || !e.selected {
                marks.push(EditMark {
                    key: k.clone(),
                    start: range.start,
                    label: lbl.map(str::to_string),
                    selected: e.selected,
                    optional: !matches!(e.kind.as_str(), "code" | "macroArg"),
                });
            }
        }
        changes.insert(path_to_uri(&path), Value::Array(list));
    }
    let (mut warnings, mut blockers, mut new_errors) = (vec![], vec![], vec![]);
    for n in &r.notes {
        let note = Note::new(&n.code, n.message.clone(), n.path.as_deref());
        if n.code == "newError" {
            new_errors.push(note);
        } else if n.severity == "blocker" {
            blockers.push(note);
        } else {
            warnings.push(note);
        }
    }
    let failed: Vec<&EngineParse> = r.parses.iter().filter(|p| !p.ok).collect();
    if let Some(p) = failed.first() {
        warnings.push(Note::new(
            "parse",
            format!(
                "{} of {} translation units could not be parsed (first: {}{}); uses in them may be missed.",
                failed.len(),
                r.parses.len(),
                p.file.display(),
                if p.config.is_empty() {
                    String::new()
                } else {
                    format!(", {}", p.config)
                }
            ),
            Some(Path::new(&p.file)),
        ));
    }
    let edit = if document_changes.is_empty() {
        json!({ "changes": changes })
    } else {
        json!({ "changes": changes, "documentChanges": document_changes })
    };
    Ok(Converted {
        edit,
        marks,
        warnings,
        blockers,
        new_errors,
        parsed: failed.is_empty(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::Origin;

    struct Texts(Vec<(PathBuf, String)>);
    impl BaseReader for Texts {
        fn read(&self, path: &Path) -> (Option<String>, Origin) {
            (
                self.0
                    .iter()
                    .find(|(p, _)| key(p) == key(path))
                    .map(|(_, t)| t.clone()),
                Origin::Buffer,
            )
        }
    }

    #[test]
    fn a_created_file_is_created_with_its_text() {
        let old = PathBuf::from(r"C:\p\a.h");
        let new = PathBuf::from(r"C:\p\a.cpp");
        let base = Texts(vec![(old.clone(), "int f() { return 1; }\n".to_string())]);
        let edit = |path: &Path, offset, length, text: &str| EngineEdit {
            path: path.to_path_buf(),
            offset,
            length,
            new_text: text.into(),
            kind: "code".into(),
            selected: true,
        };
        let r = EngineRename {
            symbol: EngineSymbol {
                name: "f".into(),
                new_name: String::new(),
                kind: "function".into(),
                declarations: vec![],
            },
            edits: vec![
                edit(&old, 7, 14, ";"),
                edit(&new, 0, 0, "#include \"a.h\"\n\n"),
                edit(&new, 0, 0, "int f() { return 1; }\n"),
            ],
            notes: vec![],
            parses: vec![],
            creates: vec![new.clone()],
        };
        let c = convert(&r, &base).unwrap();
        let files = crate::plan::files_from_workspace_edit(&c.edit, &base).unwrap();
        let by = |p: &Path| files.iter().find(|f| key(&f.path) == key(p)).unwrap();
        assert_eq!(by(&old).after.as_deref(), Some("int f();\n"));
        assert_eq!(by(&new).before, None);
        assert_eq!(
            by(&new).after.as_deref(),
            Some("#include \"a.h\"\n\nint f() { return 1; }\n")
        );
        // Existing already: refused.
        let base = Texts(vec![
            (old.clone(), "int f() { return 1; }\n".into()),
            (new.clone(), String::new()),
        ]);
        assert!(convert(&r, &base).is_err());
    }

    #[test]
    fn finds_the_name_at_and_just_after_the_cursor() {
        let path = PathBuf::from(r"C:\p\a.cpp");
        let base = Texts(vec![(path.clone(), "// é\nint old_1 = 2;\n".to_string())]);
        let at = |character| name_at(&base, &path, Position { line: 1, character });
        assert_eq!(at(4).as_deref(), Some("old_1"));
        assert_eq!(at(6).as_deref(), Some("old_1"));
        assert_eq!(at(9).as_deref(), Some("old_1"), "just after the name");
        assert_eq!(at(10), None, "between ' ' and '='");
        assert_eq!(at(12), None, "'2' is a number");
        let other = PathBuf::from(r"C:\p\b.cpp");
        assert_eq!(
            name_at(
                &base,
                &other,
                Position {
                    line: 0,
                    character: 0
                }
            ),
            None
        );
    }

    #[test]
    fn converts_byte_offsets_to_utf16_positions_and_marks_flagged_edits() {
        let path = PathBuf::from(r"C:\p\a.cpp");
        let text = "// é\nint old = 1; // old\n#define M old\n".to_string();
        let base = Texts(vec![(path.clone(), text.clone())]);
        let at = |n: usize| text.match_indices("old").nth(n).unwrap().0;
        let r: EngineRename = serde_json::from_value(json!({
            "symbol": {"name": "old", "newName": "neu", "kind": "variable", "declarations": [path]},
            "edits": [
                {"path": path, "offset": at(0), "length": 3, "newText": "neu", "kind": "code", "selected": true},
                {"path": path, "offset": at(1), "length": 3, "newText": "neu", "kind": "comment", "selected": true},
                {"path": path, "offset": at(2), "length": 3, "newText": "neu", "kind": "macroBody", "selected": false},
            ],
            "notes": [
                {"code": "macro", "severity": "warning", "message": "in a macro", "path": path},
                {"code": "clash", "severity": "blocker", "message": "clash"},
                {"code": "newError", "severity": "warning", "message": "error"},
            ],
            "parses": [{"config": "x64-debug", "file": path, "ok": true, "errors": 0}],
        }))
        .unwrap();
        let c = convert(&r, &base).unwrap();
        let edits = c.edit["changes"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap();
        assert_eq!(
            edits[0]["range"]["start"],
            json!({"line": 1, "character": 4})
        );
        assert_eq!(edits.as_array().unwrap().len(), 3);
        assert_eq!(c.marks.len(), 2);
        assert!(c.marks[0].selected && c.marks[0].optional);
        assert!(!c.marks[1].selected && c.marks[1].optional);
        assert_eq!(c.warnings.len(), 1);
        assert_eq!(c.blockers.len(), 1);
        assert_eq!(c.new_errors.len(), 1);
        assert!(c.parsed);
    }

    #[test]
    fn refuses_edits_outside_the_text() {
        let path = PathBuf::from(r"C:\p\a.cpp");
        let base = Texts(vec![(path.clone(), "int a;".into())]);
        let r: EngineRename = serde_json::from_value(json!({
            "symbol": {"name": "a", "newName": "b", "kind": "variable"},
            "edits": [{"path": path, "offset": 40, "length": 1, "newText": "b", "kind": "code", "selected": true}],
            "notes": [], "parses": [],
        }))
        .unwrap();
        assert!(convert(&r, &base).unwrap_err().contains("changed"));
    }
}
