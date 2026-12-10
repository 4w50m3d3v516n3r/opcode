//! The refactoring session of one window: open plans, guards, formatting,
//! apply and history (ADR-017).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::format::{Formatter, style_file};
use crate::guard::Guard;
use crate::history::{Entry, History, Summary};
use crate::plan::{
    Buffers, Confidence, Level, Note, RefactorPlan, Source, files_from_workspace_edit,
};
use crate::text::changed_lines;
use crate::transact::{Change, Outcome, TxError, commit};

/// What the caller knows about a refactoring before its edits.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRequest {
    pub kind: String,
    pub title: String,
    pub source: Source,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub steps: Vec<String>,
    /// The edits only make sense together (default: true).
    #[serde(default = "yes")]
    pub atomic: bool,
    #[serde(default)]
    pub warnings: Vec<Note>,
    #[serde(default)]
    pub blockers: Vec<Note>,
}

/// A label and the default selection for the edit of a plan that starts at
/// `start` in the file with `paths::key` `key`.
#[derive(Debug, Clone)]
pub struct EditMark {
    pub key: String,
    pub start: crate::text::Position,
    pub label: Option<String>,
    pub selected: bool,
    /// Not part of the unit (see `RefactorPlan::optional`).
    pub optional: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum ApplyError {
    UnknownPlan,
    Blocked { message: String },
    Edit { message: String },
    Tx(TxError),
}

impl std::fmt::Display for ApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownPlan => write!(f, "the refactoring is no longer available; run it again"),
            Self::Blocked { message } => write!(f, "{message}"),
            Self::Edit { message } => write!(f, "{message}"),
            Self::Tx(TxError::Stale { path }) => write!(
                f,
                "{} changed since the preview; run the refactoring again",
                path.display()
            ),
            Self::Tx(e) => write!(f, "{e}"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub title: String,
    pub outcome: Outcome,
}

/// The default verification level of a refactoring kind (ADR-018).
pub fn default_level(kind: &str) -> Level {
    const BUILD: [&str; 17] = [
        "rename",
        "delete",
        "renameFile",
        "move",
        "ExtractFunction",
        "DefineOutline",
        "DefineInline",
        "SpecialMembers",
        "MemberwiseConstructor",
        "ScopifyEnum",
        "signature",
        "encapsulateField",
        "class",
        "constant",
        "macro",
        "linkage",
        "struct",
    ];
    let tweak = kind.rsplit('.').next().unwrap_or(kind);
    if BUILD.contains(&tweak) {
        Level::Build
    } else {
        Level::Parse
    }
}

#[derive(Default)]
pub struct Session {
    pub guard: Guard,
    /// Per-kind overrides of the verification level (setting
    /// `refactor.verification`).
    pub levels: HashMap<String, Level>,
    pub formatter: Option<Box<dyn Formatter + Send + Sync>>,
    plans: HashMap<u64, RefactorPlan>,
    next_id: u64,
    pub history: History,
}

impl Session {
    pub fn new(guard: Guard) -> Self {
        Self {
            guard,
            ..Default::default()
        }
    }

    pub fn plan(&self, id: u64) -> Option<&RefactorPlan> {
        self.plans.get(&id)
    }

    /// A plan from an LSP `WorkspaceEdit`. `buffers` maps `paths::key` of
    /// every open editor buffer to its text.
    pub fn plan_workspace_edit(
        &mut self,
        req: PlanRequest,
        edit: &Value,
        buffers: &BTreeMap<String, String>,
    ) -> Result<RefactorPlan, String> {
        let files = files_from_workspace_edit(edit, &Buffers(buffers))?;
        self.next_id += 1;
        let mut warnings = req.warnings;
        // A blocker already says why nothing changes.
        if files.is_empty() && req.blockers.is_empty() {
            warnings.push(Note::new(
                "noChanges",
                "This refactoring changes nothing.",
                None,
            ));
        }
        let mut blockers = req.blockers;
        for f in &files {
            for p in std::iter::once(&f.path).chain(f.renamed_from.as_ref()) {
                if let Some(n) = self.guard.check(p) {
                    blockers.push(n);
                }
            }
        }
        let verification = self
            .levels
            .get(&req.kind)
            .copied()
            .unwrap_or_else(|| default_level(&req.kind));
        let mut plan = RefactorPlan {
            id: self.next_id,
            kind: req.kind,
            title: req.title,
            source: req.source,
            params: req.params,
            steps: req.steps,
            atomic: req.atomic,
            files,
            warnings,
            blockers,
            confidence: Confidence::NeedsReview,
            verification,
            checked: false,
            selected: None,
            optional: vec![],
        };
        self.recompute(&mut plan);
        self.plans.insert(plan.id, plan.clone());
        Ok(plan)
    }

    /// Format and re-rate after a change of the selection.
    fn recompute(&self, plan: &mut RefactorPlan) {
        plan.warnings
            .retain(|w| w.code != "format" && w.code != "editError");
        let mut format_notes = vec![];
        let afters: Vec<Option<String>> = plan
            .files
            .iter()
            .map(|f| {
                let after = match plan.after_of(f) {
                    Ok(a) => a,
                    Err(e) => {
                        format_notes.push(Note::new("editError", e.to_string(), Some(&f.path)));
                        return f.after.clone();
                    }
                };
                match (&after, &f.before) {
                    (Some(text), Some(before)) if !f.edits.is_empty() => {
                        self.format(&f.path, before, text, plan, f, &mut format_notes)
                    }
                    _ => after,
                }
            })
            .collect();
        for (f, a) in plan.files.iter_mut().zip(afters) {
            f.after = a;
        }
        plan.warnings.extend(format_notes);
        plan.refresh();
    }

    fn format(
        &self,
        path: &Path,
        before: &str,
        text: &str,
        plan: &RefactorPlan,
        f: &crate::plan::FileChange,
        notes: &mut Vec<Note>,
    ) -> Option<String> {
        let (Some(fmt), Some(root)) = (&self.formatter, &self.guard.root) else {
            return Some(text.to_string());
        };
        if style_file(path, root).is_none() {
            return Some(text.to_string());
        }
        let lines = match changed_lines(before, &plan.selected_edits(f)) {
            Ok(l) if !l.is_empty() => l,
            _ => return Some(text.to_string()),
        };
        match fmt.format(path, text, &lines) {
            Ok(t) => Some(t),
            Err(e) => {
                notes.push(Note::new(
                    "format",
                    format!("Not formatted: {e}"),
                    Some(path),
                ));
                Some(text.to_string())
            }
        }
    }

    /// Label edits and leave the unselected ones out of the default
    /// selection.
    pub fn mark(&mut self, id: u64, marks: &[EditMark]) -> Option<RefactorPlan> {
        let mut plan = self.plans.remove(&id)?;
        let mut selected = vec![];
        let mut partial = false;
        plan.optional.clear();
        for f in &mut plan.files {
            let k = crate::paths::key(&f.path);
            for e in &mut f.edits {
                let m = marks
                    .iter()
                    .find(|m| m.key == k && m.start == e.range.start);
                if let Some(m) = m {
                    e.label.clone_from(&m.label);
                    if m.optional {
                        plan.optional.push(e.id);
                    }
                }
                if m.is_none_or(|m| m.selected) {
                    selected.push(e.id);
                } else {
                    partial = true;
                }
            }
        }
        plan.selected = partial.then_some(selected);
        self.recompute(&mut plan);
        self.plans.insert(id, plan.clone());
        Some(plan)
    }

    /// Choose the edits to apply (`None`: all).
    pub fn select(&mut self, id: u64, selected: Option<Vec<u32>>) -> Option<RefactorPlan> {
        let mut plan = self.plans.remove(&id)?;
        plan.selected = selected;
        self.recompute(&mut plan);
        self.plans.insert(id, plan.clone());
        Some(plan)
    }

    /// Record the result of the pre-apply parse check (ADR-018): the errors
    /// the planned text adds, or why the check could not run.
    pub fn set_checked(
        &mut self,
        id: u64,
        result: Result<Vec<Note>, String>,
    ) -> Option<RefactorPlan> {
        let plan = self.plans.get_mut(&id)?;
        plan.warnings
            .retain(|w| w.code != "newError" && w.code != "notChecked");
        match result {
            Ok(errors) => {
                plan.checked = errors.is_empty();
                plan.warnings.extend(errors);
            }
            Err(reason) => {
                plan.checked = false;
                plan.warnings.push(Note::new(
                    "notChecked",
                    format!("Not checked before applying: {reason}."),
                    None,
                ));
            }
        }
        plan.refresh();
        Some(plan.clone())
    }

    /// The files of a plan whose current text differs from the planned base.
    pub fn stale_files(&self, id: u64, buffers: &BTreeMap<String, String>) -> Option<Vec<PathBuf>> {
        let plan = self.plans.get(&id)?;
        Some(
            plan.files
                .iter()
                .filter(|f| {
                    let current = match buffers.get(&crate::paths::key(&f.path)) {
                        Some(t) => Some(t.clone()),
                        None => crate::transact::read_disk(&f.path).ok().flatten(),
                    };
                    current != f.before
                })
                .map(|f| f.path.clone())
                .collect(),
        )
    }

    pub fn discard(&mut self, id: u64) {
        self.plans.remove(&id);
    }

    /// Apply a plan as one step. On success the plan becomes a history entry.
    pub fn apply(
        &mut self,
        id: u64,
        buffers: &BTreeMap<String, String>,
    ) -> Result<Applied, ApplyError> {
        let plan = self.plans.get(&id).ok_or(ApplyError::UnknownPlan)?;
        if let Some(b) = plan.blockers.first() {
            return Err(ApplyError::Blocked {
                message: b.message.clone(),
            });
        }
        if let Some(w) = plan.warnings.iter().find(|w| w.code == "editError") {
            return Err(ApplyError::Edit {
                message: w.message.clone(),
            });
        }
        let changes: Vec<Change> = plan
            .files
            .iter()
            .filter(|f| f.before != f.after)
            .map(|f| Change {
                path: f.path.clone(),
                expect: f.before.clone(),
                new: f.after.clone(),
                moved_from: f.renamed_from.clone(),
            })
            .collect();
        let outcome = commit(&changes, buffers).map_err(ApplyError::Tx)?;
        let plan = self.plans.remove(&id).expect("checked above");
        // A refactoring that changed nothing is not an undo step.
        if !changes.is_empty() {
            self.history.push(Entry {
                plan_id: plan.id,
                title: plan.title.clone(),
                changes,
            });
        }
        Ok(Applied {
            title: plan.title,
            outcome,
        })
    }

    pub fn undo(
        &mut self,
        buffers: &BTreeMap<String, String>,
    ) -> Result<Option<Applied>, ApplyError> {
        let r = self.history.undo(buffers).map_err(ApplyError::Tx)?;
        Ok(r.map(|(title, outcome)| Applied { title, outcome }))
    }

    pub fn redo(
        &mut self,
        buffers: &BTreeMap<String, String>,
    ) -> Result<Option<Applied>, ApplyError> {
        let r = self.history.redo(buffers).map_err(ApplyError::Tx)?;
        Ok(r.map(|(title, outcome)| Applied { title, outcome }))
    }

    pub fn history(&self) -> Summary {
        self.history.summary()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::{key, path_to_uri};
    use serde_json::json;

    struct Upper;
    impl Formatter for Upper {
        fn format(&self, _: &Path, text: &str, lines: &[(u32, u32)]) -> Result<String, String> {
            // Upper-cases the given lines, so the test sees which were formatted.
            Ok(text
                .split_inclusive('\n')
                .enumerate()
                .map(|(i, l)| {
                    let n = i as u32 + 1;
                    if lines.iter().any(|(a, b)| (*a..=*b).contains(&n)) {
                        l.to_uppercase()
                    } else {
                        l.to_string()
                    }
                })
                .collect())
        }
    }

    fn setup(name: &str) -> (PathBuf, Session) {
        let root =
            std::env::temp_dir().join(format!("opcode-session-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("third_party")).unwrap();
        let s = Session {
            guard: Guard {
                root: Some(root.clone()),
                protected: vec![],
                excluded: vec!["third_party".into()],
            },
            ..Default::default()
        };
        (root, s)
    }
    fn req(kind: &str) -> PlanRequest {
        serde_json::from_value(json!({"kind": kind, "title": "Test", "source": "clangd"})).unwrap()
    }
    fn edit(path: &Path, l: u32, c1: u32, c2: u32, t: &str) -> Value {
        json!({"changes": {path_to_uri(path): [
            {"range": {"start": {"line": l, "character": c1}, "end": {"line": l, "character": c2}}, "newText": t}
        ]}})
    }

    #[test]
    fn plans_applies_undoes_and_redoes() {
        let (root, mut s) = setup("flow");
        let (a, b) = (root.join("a.cpp"), root.join("b.cpp"));
        std::fs::write(&a, "int x;\n").unwrap();
        let buffers = BTreeMap::from([(key(&b), "int y;\n".to_string())]);
        let mut we = edit(&a, 0, 4, 5, "z");
        we["changes"][path_to_uri(&b)] = edit(&b, 0, 4, 5, "w")["changes"][path_to_uri(&b)].clone();
        let plan = s
            .plan_workspace_edit(req("clangd.ExtractVariable"), &we, &buffers)
            .unwrap();
        assert_eq!(plan.confidence, Confidence::NeedsReview, "not checked yet");
        assert_eq!(plan.verification, Level::Parse);
        let plan = s.set_checked(plan.id, Ok(vec![])).unwrap();
        assert_eq!(plan.confidence, Confidence::Safe);

        let applied = s.apply(plan.id, &buffers).unwrap();
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "int z;\n");
        assert_eq!(applied.outcome.buffers[0].text, "int w;\n");
        assert!(s.plan(plan.id).is_none());

        let after = BTreeMap::from([(key(&b), "int w;\n".to_string())]);
        let undone = s.undo(&after).unwrap().unwrap();
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "int x;\n");
        assert_eq!(undone.outcome.buffers[0].text, "int y;\n");
        s.redo(&buffers).unwrap().unwrap();
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "int z;\n");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn blocks_vendor_files_and_partial_atomic_plans() {
        let (root, mut s) = setup("block");
        let v = root.join("third_party/lib.h");
        std::fs::write(&v, "int x;\n").unwrap();
        let plan = s
            .plan_workspace_edit(req("rename"), &edit(&v, 0, 4, 5, "y"), &BTreeMap::new())
            .unwrap();
        assert_eq!(plan.confidence, Confidence::Unsafe);
        assert_eq!(plan.verification, Level::Build);
        assert!(matches!(
            s.apply(plan.id, &BTreeMap::new()),
            Err(ApplyError::Blocked { .. })
        ));
        assert_eq!(std::fs::read_to_string(&v).unwrap(), "int x;\n");

        let a = root.join("a.cpp");
        std::fs::write(&a, "int a, b;\n").unwrap();
        let we = json!({"changes": {path_to_uri(&a): [
            {"range": {"start": {"line": 0, "character": 4}, "end": {"line": 0, "character": 5}}, "newText": "A"},
            {"range": {"start": {"line": 0, "character": 7}, "end": {"line": 0, "character": 8}}, "newText": "B"}
        ]}});
        let plan = s
            .plan_workspace_edit(req("clangd.X"), &we, &BTreeMap::new())
            .unwrap();
        let plan = s.select(plan.id, Some(vec![2])).unwrap();
        assert_eq!(plan.files[0].after.as_deref(), Some("int a, B;\n"));
        assert_eq!(plan.confidence, Confidence::Unsafe);
        assert!(plan.warnings.iter().any(|w| w.code == "partial"));
        let plan = s.select(plan.id, None).unwrap();
        assert_eq!(plan.files[0].after.as_deref(), Some("int A, B;\n"));
        assert!(!plan.warnings.iter().any(|w| w.code == "partial"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn refuses_stale_plans_and_formats_only_changed_lines_with_a_style_file() {
        let (root, mut s) = setup("stale");
        s.formatter = Some(Box::new(Upper));
        let a = root.join("a.cpp");
        std::fs::write(&a, "int x;\nint y;\n").unwrap();
        let plan = s
            .plan_workspace_edit(req("k"), &edit(&a, 1, 4, 5, "z"), &BTreeMap::new())
            .unwrap();
        assert_eq!(
            plan.files[0].after.as_deref(),
            Some("int x;\nint z;\n"),
            "no style file: unformatted"
        );
        std::fs::write(root.join(".clang-format"), "").unwrap();
        let plan = s
            .plan_workspace_edit(req("k"), &edit(&a, 1, 4, 5, "z"), &BTreeMap::new())
            .unwrap();
        assert_eq!(plan.files[0].after.as_deref(), Some("int x;\nINT Z;\n"));

        std::fs::write(&a, "int x;\nint y; // edited\n").unwrap();
        assert_eq!(
            s.stale_files(plan.id, &BTreeMap::new()).unwrap(),
            vec![a.clone()]
        );
        let err = s.apply(plan.id, &BTreeMap::new()).unwrap_err();
        assert!(
            err.to_string().contains("changed since the preview"),
            "{err}"
        );
        assert_eq!(
            std::fs::read_to_string(&a).unwrap(),
            "int x;\nint y; // edited\n"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
