//! `file://` URIs and Windows path comparison.

use std::path::{Path, PathBuf};

/// The path of a `file://` URI (`file:///C:/a%20b/x.cpp` → `C:\a b\x.cpp`).
pub fn uri_to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    // `file:///C:/x` (local) or `file://server/share/x` (UNC).
    let (unc, rest) = match rest.strip_prefix('/') {
        Some(local) => (false, local),
        None => (true, rest),
    };
    let decoded = percent_decode(rest)?;
    let p = decoded.replace('/', "\\");
    Some(PathBuf::from(if unc { format!(r"\\{p}") } else { p }))
}

/// The `file://` URI of an absolute Windows path, as clangd writes them.
pub fn path_to_uri(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file:///");
    let s = s.strip_prefix("//").map_or(s.as_str(), |unc| {
        out = String::from("file://");
        unc
    });
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A comparison key: lower case, backslashes, no trailing separator.
pub fn key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('/', "\\").to_lowercase();
    s.trim_end_matches('\\').to_string()
}

/// Whether `path` is `dir` or inside it (case-insensitive, either slash).
pub fn is_within(path: &Path, dir: &Path) -> bool {
    let (p, d) = (key(path), key(dir));
    !d.is_empty() && (p == d || p.starts_with(&format!("{d}\\")))
}

/// `path` with 8.3 short names (`RUNNER~1` → `runneradmin`), symbolic
/// links and junctions resolved, without the `\\?\` prefix. For a path that
/// does not exist yet (a file a refactoring creates) its nearest existing
/// folder is resolved and the rest kept. `None` when nothing of it exists.
pub fn resolved(path: &Path) -> Option<PathBuf> {
    let mut tail = vec![];
    let mut p = path;
    loop {
        if let Ok(c) = std::fs::canonicalize(p) {
            let s = c.to_string_lossy();
            let s = match s.strip_prefix(r"\\?\UNC\") {
                Some(unc) => format!(r"\\{unc}"),
                None => s.strip_prefix(r"\\?\").unwrap_or(&s).to_string(),
            };
            let mut out = PathBuf::from(s);
            out.extend(tail.iter().rev());
            return Some(out);
        }
        tail.push(p.file_name()?.to_owned());
        p = p.parent()?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_short_names_and_new_files() {
        let short = Path::new(r"C:\PROGRA~1");
        if !short.exists() {
            return; // no 8.3 names on this volume
        }
        let r = resolved(&short.join(r"new-dir\new.h")).unwrap();
        assert_eq!(key(&r), key(Path::new(r"C:\Program Files\new-dir\new.h")));
        assert!(resolved(Path::new(r"Q:\no\such")).is_none() || Path::new(r"Q:\").exists());
    }

    #[test]
    fn converts_uris_both_ways() {
        let p = uri_to_path("file:///C:/My%20Projects/a%2Bb/main.cpp").unwrap();
        assert_eq!(p, PathBuf::from(r"C:\My Projects\a+b\main.cpp"));
        assert_eq!(path_to_uri(&p), "file:///C:/My%20Projects/a%2Bb/main.cpp");
        assert_eq!(
            uri_to_path("file://srv/share/x.c").unwrap(),
            PathBuf::from(r"\\srv\share\x.c")
        );
        assert!(uri_to_path("untitled:1").is_none());
    }

    #[test]
    fn compares_paths_like_windows() {
        assert!(is_within(Path::new(r"C:\P\src\a.c"), Path::new("c:/p")));
        assert!(is_within(Path::new(r"C:\P"), Path::new(r"C:\p\")));
        assert!(!is_within(Path::new(r"C:\Proj\a.c"), Path::new(r"C:\P")));
    }
}
