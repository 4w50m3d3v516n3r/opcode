//! Workspace text search with ripgrep's own crates (`ignore` + `grep-*`),
//! in-process instead of a sidecar binary (ADR-006). Honours .gitignore,
//! runs on all cores, streams batches, and can be cancelled.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub pattern: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    /// Comma-separated globs, e.g. "*.asm, src/**".
    #[serde(default)]
    pub include: String,
    #[serde(default)]
    pub exclude: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineMatch {
    pub line: u64,
    pub text: String,
    /// Byte ranges of the matches within `text` (UTF-8).
    pub ranges: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMatches {
    pub path: PathBuf,
    pub rel: String,
    pub lines: Vec<LineMatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSummary {
    pub files: usize,
    pub matches: usize,
    pub truncated: bool,
    pub cancelled: bool,
}

const MAX_LINE_PREVIEW: usize = 300;

fn globs(list: &str) -> impl Iterator<Item = &str> {
    list.split(',').map(str::trim).filter(|g| !g.is_empty())
}

/// Search `root`. `on_file` is called (from worker threads) once per file
/// with matches. Stops early when `cancel` is set or `max_matches` is hit.
pub fn search(
    root: &Path,
    q: &SearchQuery,
    max_matches: usize,
    cancel: Arc<AtomicBool>,
    on_file: impl Fn(FileMatches) + Send + Sync,
) -> Result<SearchSummary, String> {
    if q.pattern.is_empty() {
        return Ok(SearchSummary {
            files: 0,
            matches: 0,
            truncated: false,
            cancelled: false,
        });
    }
    let pattern = if q.regex {
        q.pattern.clone()
    } else {
        regex_escape(&q.pattern)
    };
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!q.case_sensitive)
        .word(q.whole_word)
        .line_terminator(Some(b'\n'))
        .build(&pattern)
        .map_err(|e| format!("invalid pattern: {e}"))?;

    let mut overrides = ignore::overrides::OverrideBuilder::new(root);
    for g in globs(&q.include) {
        overrides
            .add(g)
            .map_err(|e| format!("include '{g}': {e}"))?;
    }
    for g in globs(&q.exclude) {
        overrides
            .add(&format!("!{g}"))
            .map_err(|e| format!("exclude '{g}': {e}"))?;
    }
    let overrides = overrides.build().map_err(|e| e.to_string())?;

    let files = AtomicUsize::new(0);
    let matches = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);

    ignore::WalkBuilder::new(root)
        .hidden(true)
        .require_git(false)
        .overrides(overrides)
        .build_parallel()
        .run(|| {
            let matcher = matcher.clone();
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(0))
                .line_number(true)
                .build();
            let cancel = cancel.clone();
            let (files, matches, truncated, on_file) = (&files, &matches, &truncated, &on_file);
            Box::new(move |entry| {
                use ignore::WalkState;
                if cancel.load(Ordering::Relaxed) || truncated.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let path = entry.path();
                let mut lines = Vec::new();
                let _ = searcher.search_path(
                    &matcher,
                    path,
                    UTF8(|line_no, text| {
                        use grep_matcher::Matcher;
                        let mut ranges = Vec::new();
                        let _ = matcher.find_iter(text.as_bytes(), |m| {
                            ranges.push((m.start(), m.end()));
                            true
                        });
                        let mut text = text.trim_end_matches(['\r', '\n']).to_string();
                        if text.len() > MAX_LINE_PREVIEW {
                            let mut cut = MAX_LINE_PREVIEW;
                            while !text.is_char_boundary(cut) {
                                cut -= 1;
                            }
                            text.truncate(cut);
                            ranges.retain(|r| r.1 <= cut);
                        }
                        lines.push(LineMatch {
                            line: line_no,
                            text,
                            ranges,
                        });
                        Ok(true)
                    }),
                );
                if lines.is_empty() {
                    return WalkState::Continue;
                }
                let n: usize = lines.iter().map(|l| l.ranges.len().max(1)).sum();
                let total = matches.fetch_add(n, Ordering::Relaxed) + n;
                files.fetch_add(1, Ordering::Relaxed);
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(path)
                    .to_string_lossy()
                    .replace('\\', "/");
                on_file(FileMatches {
                    path: path.to_path_buf(),
                    rel,
                    lines,
                });
                if total >= max_matches {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                WalkState::Continue
            })
        });

    Ok(SearchSummary {
        files: files.into_inner(),
        matches: matches.into_inner(),
        truncated: truncated.into_inner(),
        cancelled: cancel.load(Ordering::Relaxed),
    })
}

fn regex_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        if "\\.+*?()|[]{}^$#&-~".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// A fresh directory per call: tests run in parallel.
    fn fixture() -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("opcode-search-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(
            root.join("src/a.asm"),
            "mov rax, 1\nMOV rbx, rax\nadd rax, 2\n",
        )
        .unwrap();
        std::fs::write(root.join("src/b.c"), "int mov = 3; // remove\n").unwrap();
        std::fs::write(root.join("build/x.asm"), "mov rax, 9\n").unwrap();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        std::fs::write(root.join("bin.dat"), [0u8, 1, 2, b'm', b'o', b'v']).unwrap();
        root
    }

    fn run(q: SearchQuery) -> (Vec<FileMatches>, SearchSummary) {
        let root = fixture();
        let found = Mutex::new(Vec::new());
        let s = search(&root, &q, 1000, Arc::new(AtomicBool::new(false)), |f| {
            found.lock().unwrap().push(f)
        })
        .unwrap();
        let mut v = found.into_inner().unwrap();
        v.sort_by(|a, b| a.rel.cmp(&b.rel));
        (v, s)
    }

    fn q(pattern: &str) -> SearchQuery {
        SearchQuery {
            pattern: pattern.into(),
            regex: false,
            case_sensitive: false,
            whole_word: false,
            include: String::new(),
            exclude: String::new(),
        }
    }

    #[test]
    fn finds_case_insensitive_and_respects_gitignore_and_binary() {
        let (files, s) = run(q("mov"));
        let rels: Vec<_> = files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["src/a.asm", "src/b.c"]);
        assert_eq!(files[0].lines.len(), 2);
        assert_eq!(files[0].lines[1].line, 2);
        assert_eq!(files[0].lines[0].ranges, vec![(0, 3)]);
        assert_eq!(s.files, 2);
    }

    #[test]
    fn whole_word_case_sensitive_and_globs() {
        let mut query = q("mov");
        query.whole_word = true;
        query.case_sensitive = true;
        query.include = "*.asm".into();
        let (files, _) = run(query);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].lines.len(), 1, "MOV and 'remove' must not match");
    }

    #[test]
    fn literal_mode_escapes_and_regex_mode_does_not() {
        assert!(run(q("rax, 1")).0.len() == 1);
        let mut r = q(r"add\s+rax");
        r.regex = true;
        assert_eq!(run(r).0.len(), 1);
        let mut bad = q("(");
        bad.regex = true;
        let root = fixture();
        assert!(search(&root, &bad, 10, Arc::new(AtomicBool::new(false)), |_| {}).is_err());
    }
}
