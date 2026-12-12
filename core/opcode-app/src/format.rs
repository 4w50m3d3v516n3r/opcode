//! Format Document for C and C++ through clang-format: in the project's
//! style where a `.clang-format` applies, otherwise LLVM's with the editor's
//! indentation and the brace placement of `format.braceStyle`. clangd can
//! only fall back to a named style, so it formats only where clang-format is
//! missing (the UI asks it then).

use std::path::{Path, PathBuf};

use opcode_refactor::format::{ClangFormat, Formatter, fallback_style, has_style_file};
use serde::Deserialize;
use tauri::State;

use crate::state::AppState;
use crate::toolchains::{Toolchains, active_arch};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatArgs {
    path: PathBuf,
    text: String,
    tab_size: u32,
    insert_spaces: bool,
    brace_style: String,
}

/// clang-format.exe: beside the validated toolchain's compilers, in MSYS2
/// UCRT64 (installed with clangd), or beside `clangd.path`.
pub fn clang_format(state: &AppState, tc: &Toolchains) -> Option<PathBuf> {
    // Before the settings lock: active_arch takes it too.
    let mut dirs: Vec<PathBuf> = tc
        .config_or_any(&active_arch(state))
        .map(|c| c.environment.bin_dirs())
        .unwrap_or_default();
    let settings = state.settings.lock().unwrap();
    let text = |k: &str| {
        settings
            .get(k)
            .and_then(|v| v.as_str().map(str::to_owned))
            .filter(|s| !s.is_empty())
    };
    if let Some(root) = text("toolchains.msys2Root") {
        dirs.push(Path::new(&root).join("ucrt64").join("bin"));
    }
    if let Some(clangd) = text("clangd.path") {
        dirs.extend(Path::new(&clangd).parent().map(Path::to_path_buf));
    }
    dirs.into_iter()
        .map(|d| d.join("clang-format.exe"))
        .find(|p| p.is_file())
}

/// The formatted text, or `None` without clang-format.
#[tauri::command(async)]
pub fn format_document(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: FormatArgs,
) -> Result<Option<String>, String> {
    let Some(exe) = clang_format(&state, &tc) else {
        return Ok(None);
    };
    let style = if has_style_file(&args.path) {
        "file".to_string()
    } else {
        fallback_style(&args.brace_style, args.tab_size, !args.insert_spaces)
    };
    ClangFormat { exe, style }
        .format(&args.path, &args.text, &[])
        .map(Some)
}
