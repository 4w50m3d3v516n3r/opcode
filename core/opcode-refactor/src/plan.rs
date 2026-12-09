//! The refactoring plan (ADR-017): what a refactoring will change, why it may
//! not be safe, and how it is verified. Every source (clangd, the sidecar,
//! AI-generated edits) produces one.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::paths::{key, uri_to_path};
use crate::text::{EditError, Position, Range, TextEdit, apply_edits};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Confidence {
    Safe,
    NeedsReview,
    Unsafe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Clangd,
    Engine,
    Ai,
}

/// Verification after apply (ADR-018).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    Parse,
    Build,
    Test,
}

/// Where the base text of a file came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    /// An editor buffer (may be unsaved).
    Buffer,
    /// The file on disk (or its absence).
    Disk,
}

/// One text edit of a plan; the preview can uncheck it by id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub id: u32,
    pub range: Range,
    pub new_text: String,
    /// Why this edit is special (in a macro body, an inactive branch, a
    /// comment, ...); shown next to it in the preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// What happens to one file. `before`/`after` are `None` when the file does
/// not exist before (created) or after (deleted, renamed away).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: PathBuf,
    pub origin: Origin,
    pub before: Option<String>,
    pub after: Option<String>,
    /// Set on the new path of a renamed file.
    pub renamed_from: Option<PathBuf>,
    /// Edits on `before` (files that are modified in place); empty for
    /// created, deleted and renamed files, which apply as a whole.
    pub edits: Vec<Edit>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub code: String,
    pub message: String,
    pub path: Option<PathBuf>,
}

impl Note {
    pub fn new(code: &str, message: impl Into<String>, path: Option<&Path>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            path: path.map(Path::to_path_buf),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefactorPlan {
    pub id: u64,
    pub kind: String,
    pub title: String,
    pub source: Source,
    pub params: Value,
    /// The steps of a multi-step refactoring, for the preview.
    pub steps: Vec<String>,
    /// The edits form one unit: applying only some of them may break the code.
    pub atomic: bool,
    pub files: Vec<FileChange>,
    pub warnings: Vec<Note>,
    pub blockers: Vec<Note>,
    pub confidence: Confidence,
    pub verification: Level,
    /// The planned result was parsed without new errors (ADR-018).
    pub checked: bool,
    /// The edit ids to apply; `None` means all of them.
    pub selected: Option<Vec<u32>>,
    /// Edits outside the unit (flagged candidates, comments): leaving them
    /// out does not make the plan partial.
    #[serde(default)]
    pub optional: Vec<u32>,
}

impl RefactorPlan {
    pub fn is_partial(&self) -> bool {
        self.selected.as_ref().is_some_and(|s| {
            let s: HashSet<u32> = s.iter().copied().collect();
            self.all_edit_ids()
                .any(|id| !s.contains(&id) && !self.optional.contains(&id))
        })
    }

    /// Recompute the confidence after the selection, the checks or the
    /// warnings changed.
    pub fn refresh(&mut self) {
        self.warnings.retain(|w| w.code != "partial");
        let partial = self.is_partial();
        if partial && self.atomic {
            self.warnings.push(Note::new(
                "partial",
                "Applying part of this refactoring may leave code that does not compile.",
                None,
            ));
        }
        self.confidence = if !self.blockers.is_empty() || (partial && self.atomic) {
            Confidence::Unsafe
        } else if !self.checked || !self.warnings.is_empty() {
            Confidence::NeedsReview
        } else {
            Confidence::Safe
        };
    }

    pub fn all_edit_ids(&self) -> impl Iterator<Item = u32> + '_ {
        self.files.iter().flat_map(|f| f.edits.iter().map(|e| e.id))
    }

    /// The text a file has after the plan with the selected edits, before
    /// formatting. Created, deleted and renamed files apply as a whole.
    pub fn after_of(&self, f: &FileChange) -> Result<Option<String>, EditError> {
        let (Some(before), Some(_)) = (&f.before, &f.after) else {
            return Ok(f.after.clone());
        };
        if f.edits.is_empty() {
            return Ok(f.after.clone());
        }
        apply_edits(before, &self.selected_edits(f)).map(Some)
    }

    /// The selected edits of a file, as text edits.
    pub fn selected_edits(&self, f: &FileChange) -> Vec<TextEdit> {
        let sel: Option<HashSet<u32>> = self.selected.as_ref().map(|s| s.iter().copied().collect());
        f.edits
            .iter()
            .filter(|e| sel.as_ref().is_none_or(|s| s.contains(&e.id)))
            .map(|e| TextEdit {
                range: e.range,
                new_text: e.new_text.clone(),
            })
            .collect()
    }
}

/// Reads a file's base text: the editor buffer if open, else the disk.
pub trait BaseReader {
    fn read(&self, path: &Path) -> (Option<String>, Origin);
}

/// Base texts from open buffers (keyed by `paths::key`) or the disk.
pub struct Buffers<'a>(pub &'a BTreeMap<String, String>);

impl BaseReader for Buffers<'_> {
    fn read(&self, path: &Path) -> (Option<String>, Origin) {
        match self.0.get(&key(path)) {
            Some(t) => (Some(t.clone()), Origin::Buffer),
            None => (std::fs::read_to_string(path).ok(), Origin::Disk),
        }
    }
}

struct Entry {
    path: PathBuf,
    origin: Origin,
    before: Option<String>,
    current: Option<String>,
    renamed_from: Option<PathBuf>,
    /// Edit groups, each relative to the text before it.
    groups: Vec<Vec<TextEdit>>,
    /// Created or renamed here: applies as a whole.
    whole: bool,
}

/// The file changes of an LSP `WorkspaceEdit` (`changes` and/or
/// `documentChanges` with text edits, create, rename and delete operations).
pub fn files_from_workspace_edit(
    edit: &Value,
    base: &dyn BaseReader,
) -> Result<Vec<FileChange>, String> {
    let mut entries: Vec<Entry> = vec![];
    let mut index: BTreeMap<String, usize> = BTreeMap::new();
    let mut entry = |path: &Path, entries: &mut Vec<Entry>| -> usize {
        *index.entry(key(path)).or_insert_with(|| {
            let (text, origin) = base.read(path);
            entries.push(Entry {
                path: path.to_path_buf(),
                origin,
                before: text.clone(),
                current: text,
                renamed_from: None,
                groups: vec![],
                whole: false,
            });
            entries.len() - 1
        })
    };
    let path_of = |uri: &Value| -> Result<PathBuf, String> {
        let u = uri.as_str().ok_or("a workspace edit without a URI")?;
        uri_to_path(u).ok_or_else(|| format!("not a file URI: {u}"))
    };
    let text_edits = |entries: &mut Vec<Entry>, i: usize, edits: &Value| -> Result<(), String> {
        let edits: Vec<TextEdit> =
            serde_json::from_value(edits.clone()).map_err(|e| format!("bad text edit: {e}"))?;
        let e = &mut entries[i];
        let cur = e
            .current
            .as_deref()
            .ok_or_else(|| format!("{} is edited but does not exist", e.path.display()))?;
        e.current =
            Some(apply_edits(cur, &edits).map_err(|x| format!("{}: {x}", e.path.display()))?);
        e.groups.push(edits);
        Ok(())
    };

    if let Some(changes) = edit.get("changes").and_then(Value::as_object) {
        for (uri, edits) in changes {
            let path = path_of(&Value::String(uri.clone()))?;
            let i = entry(&path, &mut entries);
            text_edits(&mut entries, i, edits)?;
        }
    }
    for dc in edit
        .get("documentChanges")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        match dc.get("kind").and_then(Value::as_str) {
            None => {
                let path = path_of(&dc["textDocument"]["uri"])?;
                let i = entry(&path, &mut entries);
                text_edits(&mut entries, i, &dc["edits"])?;
            }
            Some("create") => {
                let path = path_of(&dc["uri"])?;
                let i = entry(&path, &mut entries);
                let e = &mut entries[i];
                let overwrite = dc["options"]["overwrite"] == true;
                if e.current.is_some() && !overwrite {
                    if dc["options"]["ignoreIfExists"] == true {
                        continue;
                    }
                    return Err(format!("{} already exists", path.display()));
                }
                e.current = Some(String::new());
                e.whole = true;
            }
            Some("rename") => {
                let (from, to) = (path_of(&dc["oldUri"])?, path_of(&dc["newUri"])?);
                let i = entry(&from, &mut entries);
                let text = entries[i]
                    .current
                    .take()
                    .ok_or_else(|| format!("{} is renamed but does not exist", from.display()))?;
                entries[i].whole = true;
                let j = entry(&to, &mut entries);
                let t = &mut entries[j];
                if t.current.is_some() && dc["options"]["overwrite"] != true {
                    return Err(format!("{} already exists", to.display()));
                }
                t.current = Some(text);
                t.renamed_from = Some(from);
                t.whole = true;
            }
            Some("delete") => {
                let path = path_of(&dc["uri"])?;
                let i = entry(&path, &mut entries);
                let e = &mut entries[i];
                if e.current.is_none() && dc["options"]["ignoreIfNotExists"] != true {
                    return Err(format!("{} is deleted but does not exist", path.display()));
                }
                e.current = None;
                e.whole = true;
            }
            Some(k) => return Err(format!("unsupported workspace edit operation '{k}'")),
        }
    }

    let mut next_id = 1u32;
    let mut out = vec![];
    for e in entries {
        if e.before == e.current {
            continue;
        }
        let edits = if e.whole || e.groups.is_empty() {
            vec![]
        } else if e.groups.len() == 1 {
            e.groups[0].clone()
        } else {
            // Several edit groups, each against the previous result: show
            // them as one edit of the changed region.
            vec![whole_change(
                e.before.as_deref().unwrap_or(""),
                e.current.as_deref().unwrap_or(""),
            )]
        };
        let edits = edits
            .into_iter()
            .map(|t| {
                let id = next_id;
                next_id += 1;
                Edit {
                    id,
                    range: t.range,
                    new_text: t.new_text,
                    label: None,
                }
            })
            .collect();
        out.push(FileChange {
            path: e.path,
            origin: e.origin,
            before: e.before,
            after: e.current,
            renamed_from: e.renamed_from,
            edits,
        });
    }
    Ok(out)
}

/// One edit that turns `a` into `b`: the region between their common prefix
/// and suffix.
pub fn whole_change(a: &str, b: &str) -> TextEdit {
    let prefix = a
        .char_indices()
        .zip(b.chars())
        .find(|((_, x), y)| x != y)
        .map_or(a.len().min(b.len()), |((i, _), _)| i);
    let prefix = floor_char(a, prefix.min(b.len()));
    let max_suffix = (a.len() - prefix).min(b.len() - prefix);
    let mut suffix = 0;
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    while suffix < max_suffix && ab[ab.len() - 1 - suffix] == bb[bb.len() - 1 - suffix] {
        suffix += 1;
    }
    while !a.is_char_boundary(a.len() - suffix) || !b.is_char_boundary(b.len() - suffix) {
        suffix -= 1;
    }
    TextEdit {
        range: Range {
            start: position_of(a, prefix),
            end: position_of(a, a.len() - suffix),
        },
        new_text: b[prefix..b.len() - suffix].to_string(),
    }
}

fn floor_char(s: &str, mut i: usize) -> usize {
    while !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// The LSP position (UTF-16 columns) of a byte offset.
pub fn position_of(text: &str, offset: usize) -> Position {
    let before = &text[..offset];
    let line = before.matches('\n').count() as u32;
    let line_start = before.rfind('\n').map_or(0, |i| i + 1);
    let character = text[line_start..offset].encode_utf16().count() as u32;
    Position { line, character }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fake(BTreeMap<String, String>);
    impl BaseReader for Fake {
        fn read(&self, path: &Path) -> (Option<String>, Origin) {
            (self.0.get(&key(path)).cloned(), Origin::Disk)
        }
    }
    fn fake(files: &[(&str, &str)]) -> Fake {
        Fake(
            files
                .iter()
                .map(|(p, t)| (key(Path::new(p)), t.to_string()))
                .collect(),
        )
    }
    fn edit(l: u32, c1: u32, c2: u32, t: &str) -> Value {
        json!({"range": {"start": {"line": l, "character": c1}, "end": {"line": l, "character": c2}}, "newText": t})
    }

    #[test]
    fn reads_changes_and_numbers_edits() {
        let base = fake(&[
            (r"C:\p\a.cpp", "int x;\nint y;\n"),
            (r"C:\p\b.h", "int x;\n"),
        ]);
        let we = json!({"changes": {
            "file:///C:/p/a.cpp": [edit(0, 4, 5, "z"), edit(1, 4, 5, "w")],
            "file:///C:/p/b.h": [edit(0, 4, 5, "z")]
        }});
        let files = files_from_workspace_edit(&we, &base).unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].after.as_deref(), Some("int z;\nint w;\n"));
        let ids: Vec<u32> = files
            .iter()
            .flat_map(|f| f.edits.iter().map(|e| e.id))
            .collect();
        assert_eq!(ids, vec![1, 2, 3]);
    }

    #[test]
    fn reads_create_rename_delete_in_order() {
        let base = fake(&[(r"C:\p\old.h", "#pragma once\n"), (r"C:\p\gone.c", "x\n")]);
        let we = json!({"documentChanges": [
            {"kind": "rename", "oldUri": "file:///C:/p/old.h", "newUri": "file:///C:/p/new.h"},
            {"textDocument": {"uri": "file:///C:/p/new.h", "version": null}, "edits": [edit(1, 0, 0, "int v;\n")]},
            {"kind": "create", "uri": "file:///C:/p/fresh.c"},
            {"kind": "delete", "uri": "file:///C:/p/gone.c"}
        ]});
        let files = files_from_workspace_edit(&we, &base).unwrap();
        let by = |p: &str| {
            files
                .iter()
                .find(|f| key(&f.path) == key(Path::new(p)))
                .unwrap()
        };
        assert_eq!(by(r"C:\p\old.h").after, None);
        let new = by(r"C:\p\new.h");
        assert_eq!(new.before, None);
        assert_eq!(new.after.as_deref(), Some("#pragma once\nint v;\n"));
        assert_eq!(new.renamed_from.as_deref(), Some(Path::new(r"C:\p\old.h")));
        assert_eq!(by(r"C:\p\fresh.c").after.as_deref(), Some(""));
        assert_eq!(by(r"C:\p\gone.c").after, None);
    }

    #[test]
    fn rejects_edits_to_missing_files_and_bad_edits() {
        let base = fake(&[]);
        let we = json!({"changes": {"file:///C:/p/none.c": [edit(0, 0, 0, "x")]}});
        assert!(
            files_from_workspace_edit(&we, &base)
                .unwrap_err()
                .contains("does not exist")
        );
        let base = fake(&[(r"C:\p\a.c", "ab\n")]);
        let we = json!({"changes": {"file:///C:/p/a.c": [edit(0, 0, 2, "x"), edit(0, 1, 2, "y")]}});
        assert!(
            files_from_workspace_edit(&we, &base)
                .unwrap_err()
                .contains("overlap")
        );
    }

    #[test]
    fn whole_change_is_the_differing_middle() {
        let e = whole_change("int a = 1;\nint b;\n", "int a = 2;\nint b;\n");
        assert_eq!(e.new_text, "2");
        assert_eq!(
            (
                e.range.start.line,
                e.range.start.character,
                e.range.end.character
            ),
            (0, 8, 9)
        );
        assert_eq!(
            apply_edits("x😀y", &[whole_change("x😀y", "x😀z")]).unwrap(),
            "x😀z"
        );
    }
}
