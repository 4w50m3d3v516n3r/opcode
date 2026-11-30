//! Adding a package to `CMakeLists.txt` (spec section 8): `find_package` after
//! `project()` (or after the last `find_package`), and `target_link_libraries`
//! / compile definitions right after the target's definition. The result is
//! shown as a diff before anything is written; adding twice changes nothing.

use serde::{Deserialize, Serialize};

/// How a package is used from CMake.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CmakeUse {
    /// `Boost CONFIG`, `fmt CONFIG`, ... (`find_package(<this> REQUIRED)`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub find_package: Option<String>,
    /// Lines placed before the `find_package` (e.g. `find_package(PkgConfig REQUIRED)`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub setup: Vec<String>,
    /// Imported targets or plain libraries to link (`fmt::fmt`, `ws2_32`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<String>,
    /// Other imported targets the package offers (shown as alternatives).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<String>,
    /// Lines placed after the target's definition; `{target}` is replaced.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub target_lines: Vec<String>,
    /// Compile definitions (`ASIO_STANDALONE`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub definitions: Vec<String>,
    /// Shown when nothing needs to change (header-only, in the default paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl CmakeUse {
    pub fn is_empty(&self) -> bool {
        self.find_package.is_none()
            && self.targets.is_empty()
            && self.definitions.is_empty()
            && self.target_lines.is_empty()
            && self.setup.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub new_text: String,
    pub diff: String,
    /// Nothing to change: the package is already wired in.
    pub unchanged: bool,
}

/// Commands found in a CMake file: `(name lowercase, start line, end line)`
/// (0-based, inclusive), with arguments.
fn commands(text: &str) -> Vec<(String, usize, usize, String)> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < lines.len() {
        let l = strip_comment(lines[i]).trim_start();
        let name: String = l
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        if !name.is_empty() && l[name.len()..].trim_start().starts_with('(') {
            // Find the closing parenthesis (arguments may span lines).
            let mut depth = 0i32;
            let mut args = String::new();
            let mut end = i;
            let mut started = false;
            'scan: for (j, line) in lines.iter().enumerate().skip(i) {
                let s = strip_comment(line);
                let from = if j == i { s.find('(').unwrap_or(0) } else { 0 };
                for ch in s[from..].chars() {
                    match ch {
                        '(' => {
                            depth += 1;
                            if depth == 1 && !started {
                                started = true;
                                continue;
                            }
                        }
                        ')' => {
                            depth -= 1;
                            if depth == 0 {
                                end = j;
                                break 'scan;
                            }
                        }
                        _ => {}
                    }
                    if started {
                        args.push(ch);
                    }
                }
                args.push(' ');
                end = j;
            }
            out.push((name.to_ascii_lowercase(), i, end, args.trim().to_string()));
            i = end + 1;
        } else {
            i += 1;
        }
    }
    out
}

fn strip_comment(l: &str) -> &str {
    // Good enough for CMakeLists written by people: `#` outside quotes.
    let mut in_quotes = false;
    for (i, c) in l.char_indices() {
        match c {
            '"' => in_quotes = !in_quotes,
            '#' if !in_quotes => return &l[..i],
            _ => {}
        }
    }
    l
}

/// Executable and library targets defined in the file, in order.
pub fn targets(text: &str) -> Vec<String> {
    commands(text)
        .into_iter()
        .filter(|c| c.0 == "add_executable" || c.0 == "add_library")
        .filter_map(|c| c.3.split_whitespace().next().map(str::to_string))
        .filter(|t| !t.contains("::"))
        .collect()
}

/// Add `use_` to `target`. `name` labels the comment.
pub fn add(text: &str, target: &str, name: &str, use_: &CmakeUse) -> Result<Edit, String> {
    let cmds = commands(text);
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let nl_end = text.ends_with('\n');
    let def = cmds
        .iter()
        .find(|c| {
            (c.0 == "add_executable" || c.0 == "add_library")
                && c.3.split_whitespace().next() == Some(target)
        })
        .ok_or_else(|| {
            format!("No add_executable/add_library for target \"{target}\" in CMakeLists.txt.")
        })?;
    let lower = text.to_ascii_lowercase();
    let mut after_target: Vec<String> = vec![];
    for t in &use_.targets {
        let already = cmds.iter().any(|c| {
            c.0 == "target_link_libraries"
                && c.3.split_whitespace().next() == Some(target)
                && c.3.split_whitespace().any(|w| w == t)
        });
        if !already {
            after_target.push(t.clone());
        }
    }
    let mut defs = vec![];
    for d in &use_.definitions {
        let already = cmds.iter().any(|c| {
            c.0 == "target_compile_definitions"
                && c.3.split_whitespace().next() == Some(target)
                && c.3.contains(d.as_str())
        });
        if !already {
            defs.push(d.clone());
        }
    }
    let extra: Vec<String> = use_
        .target_lines
        .iter()
        .map(|l| l.replace("{target}", target))
        .filter(|l| !text.contains(l.as_str()))
        .collect();
    let find_line = use_
        .find_package
        .as_ref()
        .map(|f| format!("find_package({f} REQUIRED)"));
    let need_find = find_line.as_ref().is_some_and(|f| {
        let pkg = f["find_package(".len()..]
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        !cmds.iter().any(|c| {
            c.0 == "find_package"
                && c.3.split_whitespace().next().map(str::to_ascii_lowercase) == Some(pkg.clone())
        })
    });
    let setup: Vec<String> = use_
        .setup
        .iter()
        .filter(|s| !lower.contains(&s.to_ascii_lowercase()))
        .cloned()
        .collect();
    if !need_find
        && after_target.is_empty()
        && defs.is_empty()
        && setup.is_empty()
        && extra.is_empty()
    {
        return Ok(Edit {
            new_text: text.to_string(),
            diff: String::new(),
            unchanged: true,
        });
    }
    // 1) Lines after the target definition (inserted first: later line numbers).
    let mut block = vec![];
    if !defs.is_empty() {
        block.push(format!(
            "target_compile_definitions({target} PRIVATE {})",
            defs.join(" ")
        ));
    }
    if !after_target.is_empty() {
        block.push(format!(
            "target_link_libraries({target} PRIVATE {})",
            after_target.join(" ")
        ));
    }
    block.extend(extra);
    if !block.is_empty() {
        block.insert(0, format!("# {name} (added by Opcode)"));
        // After the target and any earlier Opcode blocks: packages appear in
        // the order they were added.
        let mut at = def.2 + 1;
        while lines
            .get(at)
            .is_some_and(|l| l.starts_with("# ") && l.trim_end().ends_with("(added by Opcode)"))
        {
            at += 1;
            while let Some(c) = cmds.iter().find(|c| c.1 == at) {
                // The commands Opcode's blocks consist of (a registry entry's
                // extra lines use generator expressions).
                let ours = matches!(
                    c.0.as_str(),
                    "target_compile_definitions"
                        | "target_link_libraries"
                        | "target_include_directories"
                        | "opcode_asm_package"
                ) || (c.0 == "target_compile_options" && c.3.contains("$<"));
                if ours {
                    at = c.2 + 1;
                } else {
                    break;
                }
            }
        }
        for (k, l) in block.into_iter().enumerate() {
            lines.insert(at + k, l);
        }
    }
    // 2) find_package after the last find_package, else after project().
    if need_find || !setup.is_empty() {
        let anchor = cmds
            .iter()
            .filter(|c| c.0 == "find_package" && c.1 < def.1)
            .map(|c| c.2)
            .max()
            .or_else(|| cmds.iter().filter(|c| c.0 == "project").map(|c| c.2).max())
            .or_else(|| {
                cmds.iter()
                    .filter(|c| c.0 == "cmake_minimum_required")
                    .map(|c| c.2)
                    .max()
            });
        let at = anchor.map(|a| a + 1).unwrap_or(0);
        let mut ins: Vec<String> = setup;
        if need_find {
            ins.push(find_line.clone().unwrap_or_default());
        }
        // Keep a blank line before when inserting after project().
        let after_project =
            anchor.is_some_and(|a| cmds.iter().any(|c| c.0 == "project" && c.2 == a));
        if after_project && lines.get(at).is_some_and(|l| !l.trim().is_empty()) {
            ins.push(String::new());
        }
        if after_project {
            ins.insert(0, String::new());
        }
        for (k, l) in ins.into_iter().enumerate() {
            lines.insert(at + k, l);
        }
    }
    let mut new_text = lines.join("\n");
    if nl_end {
        new_text.push('\n');
    }
    // Collapse a doubled blank line we may have produced.
    while new_text.contains("\n\n\n") {
        new_text = new_text.replace("\n\n\n", "\n\n");
    }
    Ok(Edit {
        diff: unified_diff(text, &new_text, "CMakeLists.txt"),
        new_text,
        unchanged: false,
    })
}

/// A minimal unified diff (line based, LCS) for review before writing.
pub fn unified_diff(old: &str, new: &str, name: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (n, m) = (a.len(), b.len());
    let mut lcs = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i][j] = if a[i] == b[j] {
                lcs[i + 1][j + 1] + 1
            } else {
                lcs[i + 1][j].max(lcs[i][j + 1])
            };
        }
    }
    // Edit script.
    let mut ops: Vec<(char, &str)> = vec![];
    let (mut i, mut j) = (0, 0);
    while i < n || j < m {
        if i < n && j < m && a[i] == b[j] {
            ops.push((' ', a[i]));
            i += 1;
            j += 1;
        } else if i < n && (j == m || lcs[i + 1][j] >= lcs[i][j + 1]) {
            // Removals before additions, like `diff -u`.
            ops.push(('-', a[i]));
            i += 1;
        } else {
            ops.push(('+', b[j]));
            j += 1;
        }
    }
    // Hunks with 3 lines of context.
    let mut out = format!("--- a/{name}\n+++ b/{name}\n");
    let changed: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter(|(_, o)| o.0 != ' ')
        .map(|(k, _)| k)
        .collect();
    if changed.is_empty() {
        return String::new();
    }
    let mut k = 0;
    while k < changed.len() {
        let start = changed[k].saturating_sub(3);
        let mut end = (changed[k] + 3).min(ops.len() - 1);
        while k + 1 < changed.len() && changed[k + 1] <= end + 4 {
            k += 1;
            end = (changed[k] + 3).min(ops.len() - 1);
        }
        let old_start = ops[..start].iter().filter(|o| o.0 != '+').count() + 1;
        let new_start = ops[..start].iter().filter(|o| o.0 != '-').count() + 1;
        let old_len = ops[start..=end].iter().filter(|o| o.0 != '+').count();
        let new_len = ops[start..=end].iter().filter(|o| o.0 != '-').count();
        out.push_str(&format!(
            "@@ -{old_start},{old_len} +{new_start},{new_len} @@\n"
        ));
        for o in &ops[start..=end] {
            out.push(o.0);
            out.push_str(o.1);
            out.push('\n');
        }
        k += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_keep_the_order_packages_were_added() {
        let base = "project(p CXX)\nadd_executable(app main.cpp)\ntarget_compile_options(app PRIVATE -Wall)\n";
        let first = CmakeUse {
            targets: vec!["Boost::headers".into()],
            ..Default::default()
        };
        let second = CmakeUse {
            definitions: vec!["ASIO_STANDALONE".into()],
            targets: vec!["ws2_32".into()],
            ..Default::default()
        };
        let t = add(base, "app", "Boost", &first).unwrap().new_text;
        let t = add(&t, "app", "ASIO", &second).unwrap().new_text;
        let boost = t.find("# Boost").unwrap();
        let asio = t.find("# ASIO").unwrap();
        let opts = t.find("target_compile_options").unwrap();
        assert!(boost < asio && asio < opts, "{t}");
    }

    const CML: &str = "cmake_minimum_required(VERSION 3.21)\nproject(app LANGUAGES CXX)\n\nset(CMAKE_CXX_STANDARD 23)\n\nadd_executable(app\n    src/main.cpp\n    src/util.cpp)\ntarget_compile_options(app PRIVATE -Wall) # warnings\n";

    fn fmt() -> CmakeUse {
        CmakeUse {
            find_package: Some("fmt CONFIG".into()),
            targets: vec!["fmt::fmt".into()],
            ..Default::default()
        }
    }

    #[test]
    fn finds_targets_including_multiline_definitions() {
        assert_eq!(targets(CML), ["app"]);
        assert_eq!(
            targets(
                "add_library(core STATIC a.c)\nadd_executable(t t.c)\nadd_library(ns::alias ALIAS core)\n"
            ),
            ["core", "t"]
        );
    }

    #[test]
    fn adds_find_package_and_link_once() {
        let e = add(CML, "app", "fmt", &fmt()).unwrap();
        assert!(!e.unchanged);
        let t = &e.new_text;
        let fp = t
            .find("find_package(fmt CONFIG REQUIRED)")
            .expect("find_package");
        assert!(fp > t.find("project(app").unwrap() && fp < t.find("add_executable").unwrap());
        let link = t
            .find("target_link_libraries(app PRIVATE fmt::fmt)")
            .expect("link");
        assert!(
            link > t.find("src/util.cpp)").unwrap(),
            "after the multi-line add_executable"
        );
        assert!(
            e.diff.contains("+find_package(fmt CONFIG REQUIRED)")
                && e.diff
                    .contains("+target_link_libraries(app PRIVATE fmt::fmt)")
        );
        assert!(
            e.diff
                .starts_with("--- a/CMakeLists.txt\n+++ b/CMakeLists.txt\n@@ ")
        );
        // Idempotent.
        let again = add(t, "app", "fmt", &fmt()).unwrap();
        assert!(again.unchanged && again.diff.is_empty());
        // A second package goes after the existing find_package.
        let spd = CmakeUse {
            find_package: Some("spdlog CONFIG".into()),
            targets: vec!["spdlog::spdlog".into()],
            ..Default::default()
        };
        let t2 = add(t, "app", "spdlog", &spd).unwrap().new_text;
        assert!(t2.find("find_package(spdlog").unwrap() > t2.find("find_package(fmt").unwrap());
        assert!(!t2.contains("\n\n\n"));
    }

    #[test]
    fn definitions_and_plain_libraries_without_find_package() {
        let asio = CmakeUse {
            targets: vec!["ws2_32".into(), "mswsock".into()],
            definitions: vec!["ASIO_STANDALONE".into()],
            ..Default::default()
        };
        let e = add(CML, "app", "ASIO", &asio).unwrap();
        assert!(
            e.new_text
                .contains("target_compile_definitions(app PRIVATE ASIO_STANDALONE)")
        );
        assert!(
            e.new_text
                .contains("target_link_libraries(app PRIVATE ws2_32 mswsock)")
        );
        assert!(!e.new_text.contains("find_package"));
        assert!(add(&e.new_text, "app", "ASIO", &asio).unwrap().unchanged);
    }

    #[test]
    fn unknown_target_is_an_error() {
        assert!(
            add(CML, "nope", "fmt", &fmt())
                .unwrap_err()
                .contains("nope")
        );
    }

    #[test]
    fn diff_of_identical_text_is_empty() {
        assert_eq!(unified_diff("a\nb\n", "a\nb\n", "x"), "");
        let d = unified_diff("a\nb\nc\n", "a\nX\nc\n", "x");
        assert!(d.contains("-b\n+X\n"), "{d}");
    }
}
