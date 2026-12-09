//! Git checkpoints before large refactorings (spec §4, ADR-018): when the
//! working tree has uncommitted changes, the user can keep them as a stash
//! entry (the working tree stays as it is) or as a WIP commit, so the state
//! before the refactoring can always be restored with git.

use std::path::Path;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// `git stash create` + `git stash store`: a stash entry; the working
    /// tree and the index are not touched. Untracked files are not included.
    Stash,
    /// `git add -A` + `git commit`: a WIP commit on the current branch.
    Commit,
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("git {} failed", args.join(" "))
        } else {
            err
        })
    }
}

/// The number of changed or untracked files under `root`; None when `root`
/// is not in a git work tree or git is not installed.
pub fn uncommitted(root: &Path) -> Option<usize> {
    git(root, &["rev-parse", "--is-inside-work-tree"]).ok()?;
    let status = git(root, &["status", "--porcelain"]).ok()?;
    Some(status.lines().filter(|l| !l.trim().is_empty()).count())
}

/// Record the uncommitted changes under `root`; returns what was made (the
/// stash entry's or the commit's id).
pub fn create(root: &Path, kind: Kind, message: &str) -> Result<String, String> {
    match kind {
        Kind::Stash => {
            let sha = git(root, &["stash", "create", message])?;
            if sha.is_empty() {
                return Err("There are no changes to tracked files to stash.".into());
            }
            git(root, &["stash", "store", "-m", message, &sha])?;
            Ok(sha)
        }
        Kind::Commit => {
            git(root, &["add", "-A"])?;
            git(root, &["commit", "-m", message])?;
            git(root, &["rev-parse", "HEAD"])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(name: &str) -> Option<std::path::PathBuf> {
        let dir = std::env::temp_dir().join(format!("opcode-ckpt-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).ok()?;
        git(&dir, &["init", "-q"]).ok()?;
        git(&dir, &["config", "user.email", "test@example.invalid"]).ok()?;
        git(&dir, &["config", "user.name", "Test"]).ok()?;
        git(&dir, &["config", "commit.gpgsign", "false"]).ok()?;
        std::fs::write(dir.join("a.cpp"), "int a;\n").ok()?;
        git(&dir, &["add", "-A"]).ok()?;
        git(&dir, &["commit", "-q", "-m", "init"]).ok()?;
        Some(dir)
    }

    #[test]
    fn a_stash_checkpoint_keeps_the_working_tree() {
        let Some(dir) = repo("stash") else {
            eprintln!("git not available: skipped");
            return;
        };
        assert_eq!(uncommitted(&dir), Some(0));
        assert!(
            create(&dir, Kind::Stash, "before").is_err(),
            "nothing to stash"
        );
        std::fs::write(dir.join("a.cpp"), "int b;\n").unwrap();
        assert_eq!(uncommitted(&dir), Some(1));
        let sha = create(&dir, Kind::Stash, "Before refactoring: Rename").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("a.cpp")).unwrap(),
            "int b;\n"
        );
        let list = git(&dir, &["stash", "list"]).unwrap();
        assert!(list.contains("Before refactoring: Rename"), "{list}");
        assert_eq!(git(&dir, &["rev-parse", "stash@{0}"]).unwrap(), sha);
        assert_eq!(uncommitted(&dir), Some(1), "the changes stay");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_commit_checkpoint_commits_everything() {
        let Some(dir) = repo("commit") else {
            eprintln!("git not available: skipped");
            return;
        };
        std::fs::write(dir.join("a.cpp"), "int b;\n").unwrap();
        std::fs::write(dir.join("new.cpp"), "int c;\n").unwrap();
        create(&dir, Kind::Commit, "WIP before refactoring").unwrap();
        assert_eq!(uncommitted(&dir), Some(0));
        assert_eq!(
            git(&dir, &["log", "-1", "--format=%s"]).unwrap(),
            "WIP before refactoring"
        );
        assert_eq!(
            uncommitted(&std::env::temp_dir().join("opcode-no-such-dir")),
            None
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
