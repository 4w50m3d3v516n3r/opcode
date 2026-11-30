//! vcpkg as the secondary C/C++ source (manifest mode, MinGW triplets):
//! the ports index from the local vcpkg clone, `vcpkg.json` edits, and the
//! CMake usage each port documents.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Value, json};

use crate::cmake_edit::CmakeUse;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    pub name: String,
    pub version: String,
    pub description: String,
    pub license: String,
    pub homepage: String,
    pub dependencies: Vec<String>,
    /// Supported platforms expression (`!uwp`, `windows & !arm`).
    pub supports: String,
}

fn text_or_lines(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a
            .iter()
            .filter_map(|x| x.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

pub fn parse_port(json_text: &str) -> Option<Port> {
    let v: Value = serde_json::from_str(json_text.trim_start_matches('\u{feff}')).ok()?;
    let version = [
        "version",
        "version-semver",
        "version-date",
        "version-string",
    ]
    .iter()
    .find_map(|k| v[*k].as_str())
    .unwrap_or("")
    .to_string();
    let deps = v["dependencies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            d.as_str()
                .map(str::to_string)
                .or_else(|| d["name"].as_str().map(str::to_string))
        })
        .filter(|d| !d.starts_with("vcpkg-"))
        .collect();
    Some(Port {
        name: v["name"].as_str()?.to_string(),
        version,
        description: text_or_lines(&v["description"]),
        license: v["license"].as_str().unwrap_or("").to_string(),
        homepage: v["homepage"].as_str().unwrap_or("").to_string(),
        dependencies: deps,
        supports: v["supports"].as_str().unwrap_or("").to_string(),
    })
}

/// All ports of a vcpkg clone (`ports/*/vcpkg.json`).
pub fn load_index(vcpkg_root: &Path) -> Vec<Port> {
    let Ok(dir) = std::fs::read_dir(vcpkg_root.join("ports")) else {
        return vec![];
    };
    let mut out: Vec<Port> = dir
        .flatten()
        .filter_map(|e| std::fs::read_to_string(e.path().join("vcpkg.json")).ok())
        .filter_map(|t| parse_port(&t))
        .filter(|p| !p.name.starts_with("vcpkg-"))
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Ranked search: exact name, name prefix, name contains, description contains.
pub fn search<'a>(index: &'a [Port], query: &str, limit: usize) -> Vec<&'a Port> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return vec![];
    }
    let mut scored: Vec<(u8, &Port)> = index
        .iter()
        .filter_map(|p| {
            let n = p.name.to_ascii_lowercase();
            let s = if n == q {
                0
            } else if n.starts_with(&q) {
                1
            } else if n.contains(&q) {
                2
            } else if p.description.to_ascii_lowercase().contains(&q) {
                3
            } else {
                return None;
            };
            Some((s, p))
        })
        .collect();
    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then(a.1.name.len().cmp(&b.1.name.len()))
            .then(a.1.name.cmp(&b.1.name))
    });
    scored.into_iter().take(limit).map(|(_, p)| p).collect()
}

/// `ports/<port>/usage` → find_package + targets (first link line primary).
pub fn parse_usage(text: &str) -> CmakeUse {
    let mut u = CmakeUse::default();
    let mut links: Vec<Vec<String>> = vec![];
    for l in text.lines().map(str::trim) {
        if let Some(rest) = l.strip_prefix("find_package(") {
            if u.find_package.is_none() {
                let args = rest.trim_end_matches(')');
                let words: Vec<&str> = args
                    .split_whitespace()
                    .filter(|w| *w != "REQUIRED")
                    .collect();
                u.find_package = Some(words.join(" "));
            }
        } else if let Some(rest) = l.strip_prefix("target_link_libraries(") {
            let args = rest.trim_end_matches(')');
            let ts: Vec<String> = args
                .split_whitespace()
                .skip(1) // the target ("main")
                .filter(|w| !matches!(*w, "PRIVATE" | "PUBLIC" | "INTERFACE"))
                .map(|w| w.trim_matches('"').to_string())
                .filter(|w| !w.starts_with('$'))
                .collect();
            if !ts.is_empty() {
                links.push(ts);
            }
        }
    }
    if let Some(first) = links.first() {
        u.targets = first.clone();
        u.alternatives = links.iter().skip(1).flatten().cloned().collect();
    }
    u
}

/// The CMake usage of a port: its `usage` file, else the CMake config files
/// it installed (after a configure).
pub fn cmake_use(vcpkg_root: &Path, port: &str, installed: Option<&Path>) -> CmakeUse {
    if let Ok(t) = std::fs::read_to_string(vcpkg_root.join("ports").join(port).join("usage")) {
        let u = parse_usage(&t);
        if !u.is_empty() {
            return u;
        }
    }
    if let Some(share) = installed.map(|i| i.join("share").join(port))
        && let Ok(dir) = std::fs::read_dir(&share)
    {
        let files: Vec<PathBuf> = dir.flatten().map(|e| e.path()).collect();
        let u = crate::msys2::cmake_use(&files, |p| std::fs::read_to_string(p).ok());
        if !u.is_empty() {
            return u;
        }
    }
    CmakeUse {
        find_package: Some(format!("{port} CONFIG")),
        note: Some(format!(
            "vcpkg documents no CMake usage for {port}; after the next configure, check build/<preset>/vcpkg_installed/<triplet>/share/{port}."
        )),
        ..Default::default()
    }
}

/// Add a port to `vcpkg.json` (created if missing). Returns the new text.
pub fn manifest_add(existing: Option<&str>, port: &str) -> Result<(String, bool), String> {
    let mut v: Value = match existing {
        Some(t) => serde_json::from_str(t.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("vcpkg.json: {e}"))?,
        None => json!({ "dependencies": [] }),
    };
    let deps = v
        .as_object_mut()
        .ok_or("vcpkg.json is not an object")?
        .entry("dependencies")
        .or_insert_with(|| json!([]));
    let arr = deps
        .as_array_mut()
        .ok_or("vcpkg.json: dependencies is not a list")?;
    let present = arr
        .iter()
        .any(|d| d.as_str() == Some(port) || d["name"].as_str() == Some(port));
    if !present {
        arr.push(json!(port));
    }
    Ok((
        serde_json::to_string_pretty(&v).map_err(|e| e.to_string())? + "\n",
        !present,
    ))
}

/// MinGW triplet for an architecture (`dynamic` or `static`).
pub fn triplet(arch: &str, linkage: &str) -> String {
    format!(
        "{}-mingw-{}",
        if arch == "x86" { "x86" } else { "x64" },
        if linkage == "static" {
            "static"
        } else {
            "dynamic"
        }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ports() {
        let p = parse_port(r#"{ "name": "fmt", "version": "12.2.1", "description": "{fmt} is a formatting library", "homepage": "https://github.com/fmtlib/fmt", "license": "MIT", "dependencies": [{ "name": "vcpkg-cmake", "host": true }, "zlib"] }"#).unwrap();
        assert_eq!(
            (p.name.as_str(), p.version.as_str(), p.license.as_str()),
            ("fmt", "12.2.1", "MIT")
        );
        assert_eq!(p.dependencies, ["zlib"]);
        let q = parse_port(r#"{ "name": "x", "version-date": "2024-01-02", "description": ["line one", "line two"] }"#).unwrap();
        assert_eq!(
            (q.version.as_str(), q.description.as_str()),
            ("2024-01-02", "line one line two")
        );
        assert!(parse_port("{ broken").is_none());
    }

    #[test]
    fn search_ranks_names_first() {
        let idx: Vec<Port> = ["fmt", "fmtlog", "spdlog", "libfmt-extra"]
            .iter()
            .map(|n| {
                parse_port(&format!(
                    r#"{{ "name": "{n}", "version": "1", "description": "uses fmt" }}"#
                ))
                .unwrap()
            })
            .collect();
        let names: Vec<&str> = search(&idx, "fmt", 10)
            .iter()
            .map(|p| p.name.as_str())
            .collect();
        assert_eq!(names, ["fmt", "fmtlog", "libfmt-extra", "spdlog"]);
        assert!(search(&idx, "  ", 10).is_empty());
    }

    #[test]
    fn parses_usage_files() {
        let u = parse_usage(
            "The package fmt provides CMake targets:\n\n    find_package(fmt CONFIG REQUIRED)\n    target_link_libraries(main PRIVATE fmt::fmt)\n\n    # Or use the header-only version\n    find_package(fmt CONFIG REQUIRED)\n    target_link_libraries(main PRIVATE fmt::fmt-header-only)\n",
        );
        assert_eq!(u.find_package.as_deref(), Some("fmt CONFIG"));
        assert_eq!(u.targets, ["fmt::fmt"]);
        assert_eq!(u.alternatives, ["fmt::fmt-header-only"]);
    }

    #[test]
    fn manifest_add_is_idempotent() {
        let (t, added) = manifest_add(None, "fmt").unwrap();
        assert!(added && t.contains("\"fmt\""));
        let (t2, added2) = manifest_add(Some(&t), "fmt").unwrap();
        assert!(!added2);
        assert_eq!(t, t2);
        let (t3, _) = manifest_add(
            Some(r#"{ "name": "app", "dependencies": [{ "name": "zlib" }] }"#),
            "fmt",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&t3).unwrap();
        assert_eq!(v["name"], "app");
        assert_eq!(v["dependencies"].as_array().unwrap().len(), 2);
        assert_eq!(triplet("x86", "static"), "x86-mingw-static");
        assert_eq!(triplet("x64", "dynamic"), "x64-mingw-dynamic");
    }
}
