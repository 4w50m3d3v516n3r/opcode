//! clang-format on the changed lines only, and only where the project asks
//! for it with a `.clang-format`/`_clang-format` file (ADR-017 §5).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::paths::is_within;

/// The style file that applies to `path`, searching up to `root`.
pub fn style_file(path: &Path, root: &Path) -> Option<PathBuf> {
    let mut dir = path.parent();
    while let Some(d) = dir {
        if !is_within(d, root) {
            break;
        }
        for name in [".clang-format", "_clang-format"] {
            let f = d.join(name);
            if f.is_file() {
                return Some(f);
            }
        }
        dir = d.parent();
    }
    None
}

pub trait Formatter {
    /// Format the given 1-based inclusive line ranges of `text`.
    fn format(&self, path: &Path, text: &str, lines: &[(u32, u32)]) -> Result<String, String>;
}

pub struct ClangFormat {
    pub exe: PathBuf,
}

impl Formatter for ClangFormat {
    fn format(&self, path: &Path, text: &str, lines: &[(u32, u32)]) -> Result<String, String> {
        use std::io::Write;
        let mut cmd = Command::new(&self.exe);
        cmd.arg("--style=file")
            .arg(format!("--assume-filename={}", path.display()))
            .args(lines.iter().map(|(a, b)| format!("--lines={a}:{b}")))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| format!("clang-format: {e}"))?;
        let mut stdin = child.stdin.take().expect("piped");
        let input = text.to_string();
        let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
        let out = child
            .wait_with_output()
            .map_err(|e| format!("clang-format: {e}"))?;
        let _ = writer.join();
        if !out.status.success() {
            return Err(format!(
                "clang-format: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        String::from_utf8(out.stdout).map_err(|_| "clang-format returned non-UTF-8 text".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_nearest_style_file_inside_the_root() {
        let root = std::env::temp_dir().join(format!("opcode-fmt-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        let file = root.join("src/deep/a.cpp");
        assert_eq!(style_file(&file, &root), None);
        std::fs::write(root.join(".clang-format"), "BasedOnStyle: LLVM\n").unwrap();
        assert_eq!(style_file(&file, &root), Some(root.join(".clang-format")));
        std::fs::write(root.join("src/_clang-format"), "BasedOnStyle: Google\n").unwrap();
        assert_eq!(
            style_file(&file, &root),
            Some(root.join("src/_clang-format"))
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
