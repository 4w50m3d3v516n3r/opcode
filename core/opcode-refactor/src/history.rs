//! One-step undo/redo of whole refactorings across files (ADR-017 §6).

use std::collections::{BTreeMap, VecDeque};

use serde::Serialize;

use crate::transact::{Change, Outcome, TxError, commit};

const LIMIT: usize = 100;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub plan_id: u64,
    pub title: String,
    pub changes: Vec<Change>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub undo: Option<String>,
    pub redo: Option<String>,
    pub entries: Vec<String>,
}

/// Applied refactorings; `cursor` entries are done, the rest were undone.
#[derive(Debug, Default)]
pub struct History {
    entries: VecDeque<Entry>,
    cursor: usize,
}

impl History {
    /// Record an applied refactoring; drops everything that was undone.
    pub fn push(&mut self, e: Entry) {
        self.entries.truncate(self.cursor);
        self.entries.push_back(e);
        if self.entries.len() > LIMIT {
            self.entries.pop_front();
        }
        self.cursor = self.entries.len();
    }

    /// The paths an undo (`redo == false`) or redo would touch, so the editor
    /// can send their buffer texts.
    pub fn next_paths(&self, redo: bool) -> Vec<std::path::PathBuf> {
        let e = if redo {
            self.entries.get(self.cursor)
        } else {
            self.cursor.checked_sub(1).and_then(|i| self.entries.get(i))
        };
        e.map(|e| e.changes.iter().map(|c| c.path.clone()).collect())
            .unwrap_or_default()
    }

    pub fn undo(
        &mut self,
        buffers: &BTreeMap<String, String>,
    ) -> Result<Option<(String, Outcome)>, TxError> {
        let Some(i) = self.cursor.checked_sub(1) else {
            return Ok(None);
        };
        let e = &self.entries[i];
        let inverse: Vec<Change> = e.changes.iter().rev().map(Change::inverse).collect();
        let out = commit(&inverse, buffers)?;
        self.cursor = i;
        Ok(Some((e.title.clone(), out)))
    }

    pub fn redo(
        &mut self,
        buffers: &BTreeMap<String, String>,
    ) -> Result<Option<(String, Outcome)>, TxError> {
        let Some(e) = self.entries.get(self.cursor) else {
            return Ok(None);
        };
        let out = commit(&e.changes, buffers)?;
        self.cursor += 1;
        Ok(Some((e.title.clone(), out)))
    }

    pub fn summary(&self) -> Summary {
        Summary {
            undo: self
                .cursor
                .checked_sub(1)
                .map(|i| self.entries[i].title.clone()),
            redo: self.entries.get(self.cursor).map(|e| e.title.clone()),
            entries: self.entries.iter().map(|e| e.title.clone()).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn undoes_and_redoes_in_order_and_refuses_stale_files() {
        let dir = std::env::temp_dir().join(format!("opcode-hist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f: PathBuf = dir.join("a.cpp");
        std::fs::write(&f, "v0").unwrap();
        let none = BTreeMap::new();
        let mut h = History::default();
        for (i, (a, b)) in [("v0", "v1"), ("v1", "v2")].into_iter().enumerate() {
            let changes = vec![Change {
                path: f.clone(),
                expect: Some(a.into()),
                new: Some(b.into()),
            }];
            commit(&changes, &none).unwrap();
            h.push(Entry {
                plan_id: i as u64,
                title: format!("step {i}"),
                changes,
            });
        }
        assert_eq!(h.summary().undo.as_deref(), Some("step 1"));
        h.undo(&none).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "v1");
        h.undo(&none).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "v0");
        assert!(h.undo(&none).unwrap().is_none());
        h.redo(&none).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "v1");
        // The user edits the file: redo must not overwrite that.
        std::fs::write(&f, "user").unwrap();
        assert!(matches!(h.redo(&none), Err(TxError::Stale { .. })));
        assert_eq!(h.summary().redo.as_deref(), Some("step 1"));
        // A new refactoring drops the undone ones.
        h.push(Entry {
            plan_id: 9,
            title: "other".into(),
            changes: vec![],
        });
        assert_eq!(h.summary().entries, vec!["step 0", "other"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
