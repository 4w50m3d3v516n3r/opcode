//! Changing several files as one step (ADR-017 §5–6): every file is checked
//! against the text the change expects, then open files are handed back to
//! the editor and closed files are written all-or-nothing.
//!
//! Apply, undo and redo are all transactions; undo is the same transaction
//! with `expect` and `new` swapped.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::paths::key;

const BOM: &str = "\u{feff}";

/// One file: it must currently hold `expect` (`None`: must not exist) and
/// will hold `new` (`None`: removed).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: PathBuf,
    pub expect: Option<String>,
    pub new: Option<String>,
    /// The file was renamed (moved) from this path: an open editor follows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved_from: Option<PathBuf>,
}

impl Change {
    pub fn inverse(&self) -> Self {
        Self {
            path: self.path.clone(),
            expect: self.new.clone(),
            new: self.expect.clone(),
            moved_from: None,
        }
    }
}

/// The changes that undo `changes`: in reverse order, and a move goes back
/// to where it came from.
pub fn invert(changes: &[Change]) -> Vec<Change> {
    let mut out: Vec<Change> = changes.iter().rev().map(Change::inverse).collect();
    for c in changes {
        if let Some(from) = &c.moved_from
            && let Some(back) = out.iter_mut().find(|i| key(&i.path) == key(from))
        {
            back.moved_from = Some(c.path.clone());
        }
    }
    out
}

/// A renamed (moved) file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Moved {
    pub from: PathBuf,
    pub to: PathBuf,
}

/// What the editor must do after a transaction.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// Open files: replace the buffer text (one undo stop), keep it unsaved.
    pub buffers: Vec<BufferText>,
    /// Files written on disk (reload them if they are open).
    pub written: Vec<PathBuf>,
    /// Files removed from disk (close them if they are open).
    pub removed: Vec<PathBuf>,
    /// Files renamed: an editor open on `from` opens `to`.
    #[serde(default)]
    pub moved: Vec<Moved>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BufferText {
    pub path: PathBuf,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum TxError {
    /// The file no longer has the text the change was planned on.
    Stale { path: PathBuf },
    /// The file is not UTF-8 text.
    Encoding { path: PathBuf },
    /// Reading or writing failed; nothing was changed.
    Io { path: PathBuf, message: String },
}

impl std::fmt::Display for TxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Stale { path } => write!(
                f,
                "{} changed since the refactoring was planned",
                path.display()
            ),
            Self::Encoding { path } => write!(f, "{} is not UTF-8 text", path.display()),
            Self::Io { path, message } => write!(f, "{}: {message}", path.display()),
        }
    }
}

/// A file's text on disk without a UTF-8 byte order mark; `None` if it does
/// not exist.
pub fn read_disk(path: &Path) -> Result<Option<String>, TxError> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let s =
                String::from_utf8(bytes).map_err(|_| TxError::Encoding { path: path.into() })?;
            Ok(Some(s.strip_prefix(BOM).map(str::to_string).unwrap_or(s)))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io(path, e)),
    }
}

fn io(path: &Path, e: impl std::fmt::Display) -> TxError {
    TxError::Io {
        path: path.into(),
        message: e.to_string(),
    }
}

fn has_bom(path: &Path) -> bool {
    std::fs::read(path).is_ok_and(|b| b.starts_with(BOM.as_bytes()))
}

#[cfg(test)]
fn injected_failure(step: usize) -> bool {
    tests::FAIL_AT.with(|f| f.get()) == Some(step)
}
#[cfg(not(test))]
fn injected_failure(_: usize) -> bool {
    false
}

fn temp_of(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    path.with_file_name(format!(".{name}.opcode-refactor.tmp"))
}

/// Run a transaction. `buffers` holds the text of every open editor buffer
/// among the paths (keyed by `paths::key`); those files are compared and
/// updated as buffers, all others on disk.
pub fn commit(changes: &[Change], buffers: &BTreeMap<String, String>) -> Result<Outcome, TxError> {
    // 1. Every file must still be what the change expects.
    for c in changes {
        let current = match buffers.get(&key(&c.path)) {
            Some(t) => Some(t.clone()),
            None => read_disk(&c.path)?,
        };
        if current != c.expect {
            return Err(TxError::Stale {
                path: c.path.clone(),
            });
        }
    }

    let mut out = Outcome::default();
    for c in changes {
        if let (Some(from), Some(_)) = (&c.moved_from, &c.new) {
            out.moved.push(Moved {
                from: from.clone(),
                to: c.path.clone(),
            });
        }
    }
    let mut disk: Vec<&Change> = vec![];
    for c in changes {
        match (&c.new, buffers.contains_key(&key(&c.path))) {
            (Some(text), true) => out.buffers.push(BufferText {
                path: c.path.clone(),
                text: text.clone(),
            }),
            _ => disk.push(c),
        }
    }

    // 2. Write every new text next to its file first; nothing is replaced yet.
    let boms: Vec<bool> = disk
        .iter()
        .map(|c| c.expect.is_some() && has_bom(&c.path))
        .collect();
    let mut temps: Vec<PathBuf> = vec![];
    let cleanup = |temps: &[PathBuf]| {
        for t in temps {
            let _ = std::fs::remove_file(t);
        }
    };
    let with_bom = |bom: bool, text: &str| {
        if bom {
            format!("{BOM}{text}")
        } else {
            text.to_string()
        }
    };
    for (c, &bom) in disk.iter().zip(&boms) {
        let Some(text) = &c.new else { continue };
        let t = temp_of(&c.path);
        let write = || -> std::io::Result<()> {
            if let Some(dir) = c.path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(&t, with_bom(bom, text))
        };
        if let Err(e) = write() {
            cleanup(&temps);
            return Err(io(&c.path, e));
        }
        temps.push(t);
    }

    // 3. Replace and remove; on a failure put back what was already done.
    let mut temp = temps.iter();
    for (i, c) in disk.iter().enumerate() {
        let r = if injected_failure(i) {
            Err(std::io::Error::other("injected failure"))
        } else {
            match &c.new {
                Some(_) => std::fs::rename(temp.next().expect("one temp per new text"), &c.path),
                None => match std::fs::remove_file(&c.path) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    r => r,
                },
            }
        };
        if let Err(e) = r {
            for (d, &bom) in disk[..i].iter().zip(&boms).rev() {
                let _ = match &d.expect {
                    Some(old) => std::fs::write(&d.path, with_bom(bom, old)),
                    None => std::fs::remove_file(&d.path),
                };
            }
            cleanup(&temps);
            return Err(io(&c.path, e));
        }
        match c.new {
            Some(_) => out.written.push(c.path.clone()),
            None => out.removed.push(c.path.clone()),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    thread_local! {
        pub static FAIL_AT: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
    }

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("opcode-tx-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Self(d)
        }
        fn p(&self, n: &str) -> PathBuf {
            self.0.join(n)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn ch(path: PathBuf, expect: Option<&str>, new: Option<&str>) -> Change {
        Change {
            path,
            expect: expect.map(Into::into),
            new: new.map(Into::into),
            moved_from: None,
        }
    }

    #[test]
    fn a_move_is_reported_and_undone_as_a_move() {
        let d = Dir::new("move");
        std::fs::write(d.p("old.h"), "x").unwrap();
        let mut to = ch(d.p("inc/new.h"), None, Some("x"));
        to.moved_from = Some(d.p("old.h"));
        let changes = vec![ch(d.p("old.h"), Some("x"), None), to];
        let out = commit(&changes, &BTreeMap::new()).unwrap();
        assert_eq!(
            out.moved,
            vec![Moved {
                from: d.p("old.h"),
                to: d.p("inc/new.h")
            }]
        );
        let back = commit(&invert(&changes), &BTreeMap::new()).unwrap();
        assert_eq!(
            back.moved,
            vec![Moved {
                from: d.p("inc/new.h"),
                to: d.p("old.h")
            }]
        );
        assert_eq!(std::fs::read_to_string(d.p("old.h")).unwrap(), "x");
        assert!(!d.p("inc/new.h").exists());
    }

    #[test]
    fn writes_creates_removes_and_undoes() {
        let d = Dir::new("ok");
        std::fs::write(d.p("a.cpp"), "old a").unwrap();
        std::fs::write(d.p("gone.h"), "gone").unwrap();
        let changes = vec![
            ch(d.p("a.cpp"), Some("old a"), Some("new a")),
            ch(d.p("sub/new.h"), None, Some("created")),
            ch(d.p("gone.h"), Some("gone"), None),
        ];
        let out = commit(&changes, &BTreeMap::new()).unwrap();
        assert_eq!(out.written.len(), 2);
        assert_eq!(out.removed, vec![d.p("gone.h")]);
        assert_eq!(std::fs::read_to_string(d.p("a.cpp")).unwrap(), "new a");
        assert_eq!(
            std::fs::read_to_string(d.p("sub/new.h")).unwrap(),
            "created"
        );
        assert!(!d.p("gone.h").exists());
        let inverse: Vec<Change> = changes.iter().map(Change::inverse).collect();
        commit(&inverse, &BTreeMap::new()).unwrap();
        assert_eq!(std::fs::read_to_string(d.p("a.cpp")).unwrap(), "old a");
        assert!(!d.p("sub/new.h").exists());
        assert_eq!(std::fs::read_to_string(d.p("gone.h")).unwrap(), "gone");
        assert_eq!(
            std::fs::read_dir(&d.0).unwrap().count(),
            3,
            "no temp files left"
        );
    }

    #[test]
    fn hands_open_files_back_to_the_editor() {
        let d = Dir::new("buf");
        std::fs::write(d.p("a.cpp"), "saved").unwrap();
        let buffers = BTreeMap::from([(key(&d.p("a.cpp")), "unsaved".to_string())]);
        let out = commit(
            &[ch(d.p("a.cpp"), Some("unsaved"), Some("refactored"))],
            &buffers,
        )
        .unwrap();
        assert_eq!(out.buffers[0].text, "refactored");
        assert_eq!(
            std::fs::read_to_string(d.p("a.cpp")).unwrap(),
            "saved",
            "disk untouched"
        );
    }

    #[test]
    fn refuses_stale_files_and_changes_nothing() {
        let d = Dir::new("stale");
        std::fs::write(d.p("a.cpp"), "a").unwrap();
        std::fs::write(d.p("b.cpp"), "edited meanwhile").unwrap();
        let err = commit(
            &[
                ch(d.p("a.cpp"), Some("a"), Some("A")),
                ch(d.p("b.cpp"), Some("b"), Some("B")),
            ],
            &BTreeMap::new(),
        )
        .unwrap_err();
        assert_eq!(err, TxError::Stale { path: d.p("b.cpp") });
        assert_eq!(std::fs::read_to_string(d.p("a.cpp")).unwrap(), "a");
    }

    #[test]
    fn rolls_back_when_a_replace_fails() {
        let d = Dir::new("fail");
        std::fs::write(d.p("a.cpp"), "a").unwrap();
        std::fs::write(d.p("c.cpp"), "c").unwrap();
        let changes = [
            ch(d.p("a.cpp"), Some("a"), Some("A")),
            ch(d.p("x.cpp"), None, Some("X")),
            ch(d.p("c.cpp"), Some("c"), None),
            ch(d.p("b.cpp"), None, Some("B")),
        ];
        // The fourth step fails after three succeeded.
        FAIL_AT.with(|f| f.set(Some(3)));
        let err = commit(&changes, &BTreeMap::new());
        FAIL_AT.with(|f| f.set(None));
        assert!(matches!(err, Err(TxError::Io { .. })), "{err:?}");
        assert_eq!(std::fs::read_to_string(d.p("a.cpp")).unwrap(), "a");
        assert_eq!(std::fs::read_to_string(d.p("c.cpp")).unwrap(), "c");
        assert!(!d.p("x.cpp").exists());
        assert!(!d.p("b.cpp").exists());
        assert_eq!(
            std::fs::read_dir(&d.0).unwrap().count(),
            2,
            "no temp files left"
        );
    }

    #[test]
    fn keeps_a_byte_order_mark() {
        let d = Dir::new("bom");
        std::fs::write(d.p("a.cpp"), format!("{BOM}int a;")).unwrap();
        assert_eq!(read_disk(&d.p("a.cpp")).unwrap().as_deref(), Some("int a;"));
        commit(
            &[ch(d.p("a.cpp"), Some("int a;"), Some("int b;"))],
            &BTreeMap::new(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(d.p("a.cpp")).unwrap(),
            format!("{BOM}int b;").into_bytes()
        );
        std::fs::write(d.p("w.cpp"), [0xff, 0xfe, 0x41, 0x00]).unwrap();
        assert!(matches!(
            read_disk(&d.p("w.cpp")),
            Err(TxError::Encoding { .. })
        ));
    }
}
