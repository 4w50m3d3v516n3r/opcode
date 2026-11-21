//! Workspace file service: directory listing, encoding-aware read/write,
//! and fast file enumeration that honours .gitignore (for quick open).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum FsError {
    #[error("{0}: {1}")]
    Io(String, std::io::Error),
    #[error("{0} looks like a binary file")]
    Binary(String),
    #[error("{0} is too large to open in the editor ({1} MB, limit {2} MB)")]
    TooLarge(String, u64, u64),
}

fn io(path: &Path, e: std::io::Error) -> FsError {
    FsError::Io(path.display().to_string(), e)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: PathBuf,
    pub kind: EntryKind,
}

/// List one directory: folders first, then files, case-insensitive order.
pub fn list_dir(path: &Path) -> Result<Vec<DirEntry>, FsError> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(path).map_err(|e| io(path, e))? {
        let Ok(entry) = entry else { continue };
        // Follow symlinks/junctions for the kind; broken links are skipped.
        let Ok(meta) = std::fs::metadata(entry.path()) else {
            continue;
        };
        out.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: entry.path(),
            kind: if meta.is_dir() {
                EntryKind::Dir
            } else {
                EntryKind::File
            },
        });
    }
    out.sort_by(|a, b| {
        (a.kind != EntryKind::Dir)
            .cmp(&(b.kind != EntryKind::Dir))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16le,
    Utf16be,
    /// Legacy single-byte fallback for files that are not valid UTF-8.
    Windows1252,
}

#[derive(Debug, Clone, Serialize)]
pub struct TextFile {
    pub text: String,
    pub encoding: Encoding,
}

pub const MAX_EDITOR_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Read a text file, detecting BOMs and falling back to Windows-1252 for
/// non-UTF-8 content. Binary files (NUL bytes without a UTF-16 BOM) are refused.
pub fn read_text(path: &Path) -> Result<TextFile, FsError> {
    let len = std::fs::metadata(path).map_err(|e| io(path, e))?.len();
    if len > MAX_EDITOR_FILE_BYTES {
        return Err(FsError::TooLarge(
            path.display().to_string(),
            len / (1024 * 1024),
            MAX_EDITOR_FILE_BYTES / (1024 * 1024),
        ));
    }
    let bytes = std::fs::read(path).map_err(|e| io(path, e))?;
    decode(&bytes).ok_or_else(|| FsError::Binary(path.display().to_string()))
}

pub fn decode(bytes: &[u8]) -> Option<TextFile> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return Some(TextFile {
            text: String::from_utf8_lossy(rest).into_owned(),
            encoding: Encoding::Utf8Bom,
        });
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, _) = encoding_rs::UTF_16LE.decode(bytes);
        return Some(TextFile {
            text: text.into_owned(),
            encoding: Encoding::Utf16le,
        });
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(bytes);
        return Some(TextFile {
            text: text.into_owned(),
            encoding: Encoding::Utf16be,
        });
    }
    let head = &bytes[..bytes.len().min(8192)];
    if head.contains(&0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => Some(TextFile {
            text: s.to_string(),
            encoding: Encoding::Utf8,
        }),
        Err(_) => {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            Some(TextFile {
                text: text.into_owned(),
                encoding: Encoding::Windows1252,
            })
        }
    }
}

pub fn encode(text: &str, encoding: Encoding) -> Vec<u8> {
    match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [&[0xEF, 0xBB, 0xBF][..], text.as_bytes()].concat(),
        Encoding::Utf16le => {
            let mut v = vec![0xFF, 0xFE];
            v.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
            v
        }
        Encoding::Utf16be => {
            let mut v = vec![0xFE, 0xFF];
            v.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
            v
        }
        Encoding::Windows1252 => encoding_rs::WINDOWS_1252.encode(text).0.into_owned(),
    }
}

/// Write atomically (temp file + rename) in the file's encoding.
pub fn write_text(path: &Path, text: &str, encoding: Encoding) -> Result<(), FsError> {
    let tmp = path.with_file_name(format!(
        ".{}.opcode-tmp",
        path.file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default()
    ));
    std::fs::write(&tmp, encode(text, encoding)).map_err(|e| io(path, e))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io(path, e)
    })
}

/// Every file under `root` honouring .gitignore/.ignore and skipping hidden
/// folders like .git. Paths are relative with '/' separators.
pub fn walk_files(root: &Path, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    for entry in ignore::WalkBuilder::new(root)
        .hidden(true)
        .git_ignore(true)
        .require_git(false)
        .build()
    {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(root) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_and_roundtrips_every_encoding() {
        let s = "mov rax, 1 ; ä€";
        for enc in [
            Encoding::Utf8,
            Encoding::Utf8Bom,
            Encoding::Utf16le,
            Encoding::Utf16be,
        ] {
            let back = decode(&encode(s, enc)).unwrap();
            assert_eq!(back.text, s, "{enc:?}");
            assert_eq!(back.encoding, enc);
        }
    }

    #[test]
    fn falls_back_to_windows_1252() {
        let t = decode(&[b'a', 0xE4, b'b']).unwrap(); // 'ä' in cp1252
        assert_eq!(t.encoding, Encoding::Windows1252);
        assert_eq!(t.text, "aäb");
        assert_eq!(encode(&t.text, t.encoding), vec![b'a', 0xE4, b'b']);
    }

    #[test]
    fn refuses_binary() {
        assert!(decode(&[0x4D, 0x5A, 0x90, 0x00, 0x03]).is_none());
    }

    #[test]
    fn lists_dirs_first_and_walks_with_gitignore() {
        let root = std::env::temp_dir().join(format!("opcode-ws-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("b.c"), "").unwrap();
        std::fs::write(root.join("A.asm"), "").unwrap();
        std::fs::write(root.join("src/main.c"), "").unwrap();
        std::fs::write(root.join("build/out.o"), "").unwrap();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();

        let names: Vec<_> = list_dir(&root)
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, vec!["build", "src", ".gitignore", "A.asm", "b.c"]);

        let mut files = walk_files(&root, 100);
        files.sort();
        assert_eq!(files, vec!["A.asm", "b.c", "src/main.c"]);
    }

    #[test]
    fn write_text_is_atomic_and_keeps_encoding() {
        let p = std::env::temp_dir().join(format!("opcode-wt-{}.s", std::process::id()));
        write_text(&p, "nop\r\n", Encoding::Utf8Bom).unwrap();
        let t = read_text(&p).unwrap();
        assert_eq!(
            (t.text.as_str(), t.encoding),
            ("nop\r\n", Encoding::Utf8Bom)
        );
        let _ = std::fs::remove_file(p);
    }
}
