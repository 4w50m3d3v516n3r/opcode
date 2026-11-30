//! MSYS2 (pacman) as the primary C/C++ package source: search, details,
//! installed state, and how an installed package is used from CMake (its
//! CMake config files, else pkg-config, else header-only).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use regex::Regex;
use serde::Serialize;

use crate::cmake_edit::CmakeUse;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// Full package name (`mingw-w64-ucrt-x86_64-fmt`).
    pub package: String,
    /// Without the environment prefix (`fmt`).
    pub name: String,
    pub version: String,
    pub description: String,
    pub installed: bool,
}

/// `pacman -Ss` output, restricted to one environment's prefix.
pub fn parse_search(text: &str, prefix: &str) -> Vec<Hit> {
    let mut out = vec![];
    let mut lines = text.lines().peekable();
    while let Some(head) = lines.next() {
        if head.starts_with(' ') || head.trim().is_empty() {
            continue;
        }
        // "ucrt64/mingw-w64-ucrt-x86_64-fmt 12.1.0-1 [installed]"
        let mut parts = head.split_whitespace();
        let Some(repo_name) = parts.next() else {
            continue;
        };
        let version = parts.next().unwrap_or("").to_string();
        let installed = head.contains("[installed");
        let package = repo_name
            .rsplit('/')
            .next()
            .unwrap_or(repo_name)
            .to_string();
        let description = lines
            .peek()
            .filter(|l| l.starts_with(' '))
            .map(|l| l.trim().trim_end_matches(" (mingw-w64)").to_string())
            .unwrap_or_default();
        if lines.peek().is_some_and(|l| l.starts_with(' ')) {
            lines.next();
        }
        let Some(name) = package.strip_prefix(&format!("{prefix}-")) else {
            continue;
        };
        out.push(Hit {
            name: name.to_string(),
            package,
            version,
            description,
            installed,
        });
    }
    out
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub package: String,
    pub version: String,
    pub description: String,
    pub url: String,
    pub licenses: String,
    pub depends: Vec<String>,
    pub installed_size: String,
    pub download_size: String,
}

/// `pacman -Si` (or `-Qi`) "Key : value" output.
pub fn parse_info(text: &str) -> Info {
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    let mut last = String::new();
    for l in text.lines() {
        if let Some((k, v)) = l.split_once(" : ") {
            last = k.trim().to_string();
            map.insert(last.clone(), v.trim().to_string());
        } else if l.starts_with(' ') && !last.is_empty() {
            let e = map.entry(last.clone()).or_default();
            e.push(' ');
            e.push_str(l.trim());
        }
    }
    let get = |k: &str| map.get(k).cloned().unwrap_or_default();
    let depends = get("Depends On");
    Info {
        package: get("Name"),
        version: get("Version"),
        description: get("Description")
            .trim_end_matches(" (mingw-w64)")
            .to_string(),
        url: get("URL"),
        licenses: get("Licenses"),
        depends: if depends == "None" {
            vec![]
        } else {
            depends.split_whitespace().map(str::to_string).collect()
        },
        installed_size: get("Installed Size"),
        download_size: get("Download Size"),
    }
}

/// `pacman -Ql` lines → file paths under the MSYS2 root.
pub fn parse_file_list(text: &str, root: &Path) -> Vec<PathBuf> {
    text.lines()
        .filter_map(|l| l.split_once(' ').map(|(_, p)| p.trim()))
        .filter(|p| !p.ends_with('/'))
        .map(|p| root.join(p.trim_start_matches('/').replace('/', "\\")))
        .collect()
}

/// How to use an installed package from CMake, from its files.
/// `read` reads a file's text (tests pass a map).
pub fn cmake_use(files: &[PathBuf], read: impl Fn(&Path) -> Option<String>) -> CmakeUse {
    let lib_cmake = |p: &Path| {
        let s = p
            .display()
            .to_string()
            .replace('\\', "/")
            .to_ascii_lowercase();
        s.contains("/lib/cmake/")
            || s.contains("/share/cmake/")
            || s.contains("/share/") && s.ends_with("config.cmake")
    };
    // Config files: <Name>Config.cmake or <name>-config.cmake.
    let mut configs: Vec<(String, &PathBuf)> = files
        .iter()
        .filter(|p| lib_cmake(p))
        .filter_map(|p| {
            let f = p.file_name()?.to_str()?;
            let name = f
                .strip_suffix("Config.cmake")
                .or_else(|| f.strip_suffix("-config.cmake"))?;
            (!name.is_empty() && !name.ends_with("Version") && !name.ends_with("-version"))
                .then(|| (name.to_string(), p))
        })
        .collect();
    configs.sort_by_key(|(n, _)| n.len());
    if let Some((name, cfg)) = configs.first() {
        let dir = cfg.parent().map(Path::to_path_buf).unwrap_or_default();
        let re = Regex::new(r"add_library\(\s*([A-Za-z0-9_.+-]+::[A-Za-z0-9_.+-]+)\s+(?:SHARED|STATIC|INTERFACE|UNKNOWN|MODULE|OBJECT)?\s*IMPORTED").unwrap();
        let mut found: Vec<String> = vec![];
        for f in files.iter().filter(|p| p.parent() == Some(dir.as_path())) {
            if let Some(text) = read(f) {
                for c in re.captures_iter(&text) {
                    if !found.contains(&c[1].to_string()) {
                        found.push(c[1].to_string());
                    }
                }
            }
        }
        // Prefer `<name>::<name>`, then names without header-only/static variants.
        let lname = name.to_ascii_lowercase();
        found.sort_by_key(|t| {
            let l = t.to_ascii_lowercase();
            let (ns, item) = l.split_once("::").unwrap_or((&l, ""));
            let exact = ns == lname && item == lname;
            let variant = item.contains("header") || item.contains("static") || item.contains("_c");
            (!exact, variant, t.len())
        });
        let mut targets = found.clone();
        let primary: Vec<String> = targets.drain(..targets.len().min(1)).collect();
        return CmakeUse {
            find_package: Some(format!("{name} CONFIG")),
            targets: primary,
            alternatives: targets,
            note: found.is_empty().then(|| format!("{name} has a CMake package but no imported targets were found; link it manually.")),
            ..Default::default()
        };
    }
    // pkg-config.
    let pcs: Vec<String> = files
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "pc"))
        .filter_map(|p| p.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .collect();
    if let Some(pc) = pcs.first() {
        let var: String = pc
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_uppercase()
                } else {
                    '_'
                }
            })
            .collect();
        return CmakeUse {
            setup: vec![
                "find_package(PkgConfig REQUIRED)".into(),
                format!("pkg_check_modules({var} REQUIRED IMPORTED_TARGET {pc})"),
            ],
            targets: vec![format!("PkgConfig::{var}")],
            ..Default::default()
        };
    }
    CmakeUse {
        note: Some("Header-only (or no CMake package): the headers are in the toolchain's include path, nothing to link.".into()),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_search_output_for_one_environment() {
        let t = "ucrt64/mingw-w64-ucrt-x86_64-fmt 12.1.0-1 [installed]\n    Open-source formatting library for C++ (mingw-w64)\nclang64/mingw-w64-clang-x86_64-fmt 12.1.0-1\n    Open-source formatting library for C++ (mingw-w64)\nucrt64/mingw-w64-ucrt-x86_64-nlohmann-json 3.12.0-1\n    JSON for Modern C++ (mingw-w64)\n";
        let h = parse_search(t, "mingw-w64-ucrt-x86_64");
        assert_eq!(h.len(), 2);
        assert_eq!(
            (h[0].name.as_str(), h[0].installed, h[0].version.as_str()),
            ("fmt", true, "12.1.0-1")
        );
        assert_eq!(h[0].description, "Open-source formatting library for C++");
        assert_eq!(
            (h[1].name.as_str(), h[1].installed),
            ("nlohmann-json", false)
        );
    }

    #[test]
    fn parses_info() {
        let t = "Repository      : ucrt64\nName            : mingw-w64-ucrt-x86_64-spdlog\nVersion         : 1.17.0-3\nDescription     : Fast C++ logging library (mingw-w64)\nURL             : https://github.com/gabime/spdlog\nLicenses        : MIT\nDepends On      : mingw-w64-ucrt-x86_64-fmt  mingw-w64-ucrt-x86_64-gcc-libs\nDownload Size   : 300.00 KiB\nInstalled Size  : 1.5 MiB\n";
        let i = parse_info(t);
        assert_eq!(i.package, "mingw-w64-ucrt-x86_64-spdlog");
        assert_eq!(i.licenses, "MIT");
        assert_eq!(
            i.depends,
            [
                "mingw-w64-ucrt-x86_64-fmt",
                "mingw-w64-ucrt-x86_64-gcc-libs"
            ]
        );
        assert_eq!(i.installed_size, "1.5 MiB");
        assert_eq!(i.description, "Fast C++ logging library");
        assert!(parse_info("Depends On      : None\n").depends.is_empty());
    }

    #[test]
    fn cmake_use_from_config_targets_pkgconfig_or_header_only() {
        let root = Path::new(r"C:\msys64");
        let fmt_files = parse_file_list(
            "p /ucrt64/lib/cmake/fmt/\np /ucrt64/lib/cmake/fmt/fmt-config.cmake\np /ucrt64/lib/cmake/fmt/fmt-config-version.cmake\np /ucrt64/lib/cmake/fmt/fmt-shared-targets.cmake\np /ucrt64/include/fmt/core.h\n",
            root,
        );
        let u = cmake_use(&fmt_files, |p| {
            p.ends_with("fmt-shared-targets.cmake").then(|| {
                "add_library(fmt::fmt SHARED IMPORTED)\nadd_library(fmt::fmt-header-only INTERFACE IMPORTED)\n".to_string()
            })
        });
        assert_eq!(u.find_package.as_deref(), Some("fmt CONFIG"));
        assert_eq!(u.targets, ["fmt::fmt"]);
        assert_eq!(u.alternatives, ["fmt::fmt-header-only"]);

        let boost = parse_file_list(
            "p /ucrt64/lib/cmake/Boost-1.91.0/BoostConfig.cmake\np /ucrt64/lib/cmake/Boost-1.91.0/BoostConfigVersion.cmake\n",
            root,
        );
        let u = cmake_use(&boost, |_| None);
        assert_eq!(u.find_package.as_deref(), Some("Boost CONFIG"));

        let zlib = parse_file_list(
            "p /ucrt64/lib/pkgconfig/zlib.pc\np /ucrt64/include/zlib.h\n",
            root,
        );
        let u = cmake_use(&zlib, |_| None);
        assert_eq!(u.targets, ["PkgConfig::ZLIB"]);
        assert_eq!(
            u.setup,
            [
                "find_package(PkgConfig REQUIRED)",
                "pkg_check_modules(ZLIB REQUIRED IMPORTED_TARGET zlib)"
            ]
        );

        let hdr = parse_file_list("p /ucrt64/include/stb_image.h\n", root);
        assert!(cmake_use(&hdr, |_| None).is_empty());
    }
}
