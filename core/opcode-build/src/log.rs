//! Build log structure (ADR-011 §6): per-target sections from Ninja's
//! progress lines, and per-file timings from the `.ninja_log` lines a build
//! appended.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::cmake::Target;

/// Assigns each output line to a section (a CMake target, or a phase name).
pub struct Sectionizer {
    /// Lowercased artifact file name → target.
    artifacts: HashMap<String, String>,
    current: String,
}

impl Sectionizer {
    pub fn new(initial: &str, targets: &[Target]) -> Self {
        let mut artifacts = HashMap::new();
        for t in targets {
            for a in &t.artifacts {
                if let Some(n) = a.file_name() {
                    artifacts.insert(n.to_string_lossy().to_ascii_lowercase(), t.name.clone());
                }
            }
        }
        Self {
            artifacts,
            current: initial.to_string(),
        }
    }

    pub fn section(&mut self, line: &str) -> &str {
        if let Some(i) = line
            .find("CMakeFiles/")
            .or_else(|| line.find("CMakeFiles\\"))
        {
            let rest = &line[i + 11..];
            if let Some(end) = rest.find(".dir") {
                self.current = rest[..end].to_string();
                return &self.current;
            }
        }
        // "[5/5] Linking C executable app.exe"
        if let Some(i) = line.find("Linking ")
            && let Some(file) = line[i..].split_whitespace().last()
        {
            let name = Path::new(file)
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if let Some(t) = self.artifacts.get(&name) {
                self.current = t.clone();
            }
        }
        &self.current
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timing {
    /// Ninja output (object file, executable, ...), relative to the build folder.
    pub output: String,
    /// Source file for object files, when known.
    pub source: Option<PathBuf>,
    pub ms: u64,
}

/// Size of `.ninja_log` before a build, so only its new lines are read after.
pub fn log_offset(build_dir: &Path) -> u64 {
    std::fs::metadata(build_dir.join(".ninja_log"))
        .map(|m| m.len())
        .unwrap_or(0)
}

/// Lines appended since `offset`: `start end mtime output hash` (v5–v7).
pub fn timings_since(
    build_dir: &Path,
    offset: u64,
    sources: &HashMap<String, PathBuf>,
) -> Vec<Timing> {
    let Ok(bytes) = std::fs::read(build_dir.join(".ninja_log")) else {
        return vec![];
    };
    // Ninja may have rewritten (recompacted) the log: then read all of it.
    let start = if (offset as usize) <= bytes.len() {
        offset as usize
    } else {
        0
    };
    parse(&String::from_utf8_lossy(&bytes[start..]), sources)
}

pub fn parse(text: &str, sources: &HashMap<String, PathBuf>) -> Vec<Timing> {
    let mut by_output: HashMap<String, Timing> = HashMap::new();
    for line in text.lines() {
        if line.starts_with('#') {
            continue;
        }
        let f: Vec<&str> = line.split('\t').collect();
        if f.len() < 4 {
            continue;
        }
        let (Ok(s), Ok(e)) = (f[0].parse::<u64>(), f[1].parse::<u64>()) else {
            continue;
        };
        let output = f[3].to_string();
        if output == "clean" {
            continue; // the phony target of a rebuild's clean step
        }
        let source = sources.get(&norm(&output)).cloned();
        by_output.insert(
            output.clone(),
            Timing {
                output,
                source,
                ms: e.saturating_sub(s),
            },
        );
    }
    let mut v: Vec<Timing> = by_output.into_values().collect();
    v.sort_by(|a, b| b.ms.cmp(&a.ms).then(a.output.cmp(&b.output)));
    v
}

/// Ninja output paths compare with `/` and case-insensitively.
pub fn norm(output: &str) -> String {
    output.replace('\\', "/").to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sections_follow_targets() {
        let t = Target {
            name: "app".into(),
            kind: "EXECUTABLE".into(),
            artifacts: vec![PathBuf::from(r"C:\p\build\app.exe")],
            sources: vec![],
        };
        let mut s = Sectionizer::new("Configure", &[t]);
        assert_eq!(s.section("-- Configuring done"), "Configure");
        assert_eq!(
            s.section("[1/3] Building C object CMakeFiles/mathlib.dir/src/math.c.obj"),
            "mathlib"
        );
        assert_eq!(s.section("C:/p/src/math.c:3:1: warning: x"), "mathlib");
        assert_eq!(s.section("[3/3] Linking C executable app.exe"), "app");
    }

    #[test]
    fn timings_keep_the_last_entry_per_output_slowest_first() {
        let log = "# ninja log v7\n0\t120\t0\tCMakeFiles/app.dir/main.c.obj\tab\n10\t30\t0\tCMakeFiles/app.dir/util.c.obj\tcd\n130\t400\t0\tCMakeFiles/app.dir/main.c.obj\tef\n400\t450\t0\tapp.exe\t12\n";
        let sources = HashMap::from([(
            "cmakefiles/app.dir/main.c.obj".to_string(),
            PathBuf::from(r"C:\p\main.c"),
        )]);
        let t = parse(log, &sources);
        assert_eq!(t[0].ms, 270);
        assert_eq!(t[0].source, Some(PathBuf::from(r"C:\p\main.c")));
        assert_eq!(t.len(), 3);
        assert_eq!(t[2].ms, 20);
    }
}
