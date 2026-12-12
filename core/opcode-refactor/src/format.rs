//! clang-format: on a refactoring's changed lines only, and only where the
//! project asks for it with a `.clang-format`/`_clang-format` file (ADR-017
//! §5); on a whole document for Format Document, in the project's style or,
//! without one, in the style the user chose (`format.braceStyle`).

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

/// Whether a `.clang-format`/`_clang-format` file applies to `path`: any
/// folder above it, as clang-format and clangd themselves search.
pub fn has_style_file(path: &Path) -> bool {
    path.ancestors()
        .skip(1)
        .any(|d| d.join(".clang-format").is_file() || d.join("_clang-format").is_file())
}

/// The values of `format.braceStyle` and clang-format's `BreakBeforeBraces`
/// for them.
pub const BRACE_STYLES: [(&str, &str); 4] = [
    ("attach", "Attach"),
    ("linux", "Linux"),
    ("stroustrup", "Stroustrup"),
    ("allman", "Allman"),
];

/// The style for a file without a `.clang-format`: LLVM's, with the editor's
/// indentation and the chosen brace placement. `attach` keeps LLVM's braces
/// (and its one-line short functions); the others put a function's brace on
/// its own line, so a short function is never kept on one line either.
pub fn fallback_style(brace: &str, indent: u32, tabs: bool) -> String {
    let indent = indent.clamp(1, 16);
    let braces = BRACE_STYLES
        .iter()
        .find(|(k, _)| *k == brace)
        .map_or("Attach", |(_, v)| v);
    let mut style = format!(
        "{{BasedOnStyle: LLVM, IndentWidth: {indent}, TabWidth: {indent}, \
         AccessModifierOffset: -{indent}, UseTab: {}, BreakBeforeBraces: {braces}",
        if tabs { "ForIndentation" } else { "Never" }
    );
    if braces != "Attach" {
        style.push_str(", AllowShortFunctionsOnASingleLine: None");
    }
    style.push('}');
    style
}

/// The style for a new project's files: the chosen braces, the templates' 4
/// spaces. Includes keep their order (winsock2.h before windows.h) and lines
/// their breaks.
pub fn template_style(brace: &str) -> String {
    let style = fallback_style(brace, 4, false);
    format!(
        "{}, SortIncludes: Never, ColumnLimit: 0}}",
        style.trim_end_matches('}')
    )
}

/// Put the braces of a new project's C and C++ files where `brace` says.
/// `attach` is how the templates are written: nothing to do.
pub fn format_new_files(exe: &Path, files: &[PathBuf], brace: &str) -> Result<(), String> {
    if brace == "attach" || !BRACE_STYLES.iter().any(|(k, _)| *k == brace) {
        return Ok(());
    }
    let f = ClangFormat {
        exe: exe.to_path_buf(),
        style: template_style(brace),
    };
    for p in files {
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !["c", "h", "cpp", "hpp", "cc", "cxx", "hh", "hxx"].contains(&ext) {
            continue;
        }
        let io = |e: std::io::Error| format!("{}: {e}", p.display());
        let text = std::fs::read_to_string(p).map_err(io)?;
        std::fs::write(p, f.format(p, &text, &[])?).map_err(io)?;
    }
    Ok(())
}

pub trait Formatter {
    /// Format the given 1-based inclusive line ranges of `text`.
    fn format(&self, path: &Path, text: &str, lines: &[(u32, u32)]) -> Result<String, String>;
}

pub struct ClangFormat {
    pub exe: PathBuf,
    /// clang-format's `--style`: `file` (the project's) or a style itself.
    pub style: String,
}

impl ClangFormat {
    /// In the style of the project's `.clang-format` (refactorings, ADR-017).
    pub fn project(exe: PathBuf) -> Self {
        Self {
            exe,
            style: "file".into(),
        }
    }
}

impl Formatter for ClangFormat {
    fn format(&self, path: &Path, text: &str, lines: &[(u32, u32)]) -> Result<String, String> {
        use std::io::Write;
        let mut cmd = Command::new(&self.exe);
        cmd.arg(format!("--style={}", self.style))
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

    #[test]
    fn a_style_file_in_any_folder_above_applies() {
        let root = std::env::temp_dir().join(format!("opcode-fmt-up-{}", std::process::id()));
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        let file = root.join("a/b/x.c");
        std::fs::write(root.join("_clang-format"), "BasedOnStyle: GNU\n").unwrap();
        assert!(has_style_file(&file));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_fallback_style_follows_the_setting_and_the_editor() {
        assert_eq!(
            fallback_style("attach", 4, false),
            "{BasedOnStyle: LLVM, IndentWidth: 4, TabWidth: 4, AccessModifierOffset: -4, \
             UseTab: Never, BreakBeforeBraces: Attach}"
        );
        assert_eq!(
            fallback_style("allman", 8, true),
            "{BasedOnStyle: LLVM, IndentWidth: 8, TabWidth: 8, AccessModifierOffset: -8, \
             UseTab: ForIndentation, BreakBeforeBraces: Allman, \
             AllowShortFunctionsOnASingleLine: None}"
        );
        // Unknown values (a hand-edited settings file) keep LLVM's braces.
        assert!(fallback_style("k&r", 2, false).ends_with("BreakBeforeBraces: Attach}"));
    }

    #[test]
    fn new_files_get_the_chosen_braces_and_keep_their_includes() {
        let exe = PathBuf::from(r"C:\msys64\ucrt64\bin\clang-format.exe");
        if !exe.is_file() {
            eprintln!("skipped: no {}", exe.display());
            return;
        }
        let dir = std::env::temp_dir().join(format!("opcode-fmt-new-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (c, txt) = (dir.join("a.c"), dir.join("README.md"));
        let src = "#include <winsock2.h>\n#include <windows.h>\n#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n";
        std::fs::write(&c, src).unwrap();
        std::fs::write(&txt, src).unwrap();
        let files = [c.clone(), txt.clone()];
        format_new_files(&exe, &files, "attach").unwrap();
        assert_eq!(std::fs::read_to_string(&c).unwrap(), src);
        format_new_files(&exe, &files, "allman").unwrap();
        assert_eq!(
            std::fs::read_to_string(&c).unwrap(),
            src.replace("main(void) {", "main(void)\n{")
        );
        assert_eq!(std::fs::read_to_string(&txt).unwrap(), src);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// With MSYS2's clang-format (installed with clangd): skipped without it.
    #[test]
    fn clang_format_puts_braces_where_the_style_says() {
        let exe = PathBuf::from(r"C:\msys64\ucrt64\bin\clang-format.exe");
        if !exe.is_file() {
            eprintln!("skipped: no {}", exe.display());
            return;
        }
        let src = "int main(void) {\n  if (1) { return 0; }\n  return 1;\n}\n";
        let run = |brace: &str| {
            ClangFormat {
                exe: exe.clone(),
                style: fallback_style(brace, 4, false),
            }
            .format(Path::new("x.c"), src, &[])
            .unwrap()
        };
        assert_eq!(
            run("linux"),
            "int main(void)\n{\n    if (1) {\n        return 0;\n    }\n    return 1;\n}\n"
        );
        assert_eq!(
            run("allman"),
            "int main(void)\n{\n    if (1)\n    {\n        return 0;\n    }\n    return 1;\n}\n"
        );
        assert_eq!(
            run("attach"),
            "int main(void) {\n    if (1) {\n        return 0;\n    }\n    return 1;\n}\n"
        );
    }
}
