//! The assembly package registry (spec section 8): a JSON index (bundled in
//! `registry/`, more index URLs from settings), installs verified by SHA-256
//! into a per-user store, CMake wiring through a small helper file in the
//! project, and "Search GitHub" for unvetted libraries.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::cmake_edit::CmakeUse;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub packages: Vec<Entry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub version: String,
    pub description: String,
    /// `nasm` or `gas`.
    pub assembler: String,
    /// GAS only: `intel`, `att` or `both`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub syntax: Option<String>,
    #[serde(default)]
    pub arch: Vec<String>,
    pub license: String,
    #[serde(default)]
    pub homepage: String,
    pub source: Source,
    /// Include folders, relative to the package root.
    #[serde(default)]
    pub include: Vec<String>,
    /// Libraries to link (paths relative to the package root).
    #[serde(default)]
    pub libs: Vec<String>,
    /// Extra CMake lines for the target (`{target}` is replaced).
    #[serde(default)]
    pub cmake: Vec<String>,
    /// How to use it (shown after install).
    #[serde(default)]
    pub usage: String,
    /// Assembled and linked by Opcode's registry test (`opcode-pkg --test registry`).
    #[serde(default)]
    pub verified: Option<Verified>,
    /// Not from a registry (GitHub search): nobody checked it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unvetted: bool,
    /// Index the entry came from (filled when loading).
    #[serde(default, skip_deserializing)]
    pub index_base: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Verified {
    pub assembler: String,
    pub linker: String,
    pub date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// Individual files (relative URLs resolve against the index).
    Files(Vec<FileSource>),
    /// One archive (`.tar.gz` or `.zip`); `root` is the folder inside it.
    Archive {
        url: String,
        sha256: String,
        root: String,
    },
}

impl Default for Source {
    fn default() -> Self {
        Self::Files(vec![])
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileSource {
    pub path: String,
    pub url: String,
    pub sha256: String,
}

pub fn parse_index(text: &str, base: &str) -> Result<Index, String> {
    let mut idx: Index = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("registry index: {e}"))?;
    for p in &mut idx.packages {
        p.index_base = base.to_string();
    }
    Ok(idx)
}

pub fn search<'a>(packages: &'a [Entry], query: &str, assembler: Option<&str>) -> Vec<&'a Entry> {
    let q = query.trim().to_ascii_lowercase();
    packages
        .iter()
        .filter(|p| assembler.is_none_or(|a| p.assembler == a))
        .filter(|p| {
            q.is_empty()
                || p.name.to_ascii_lowercase().contains(&q)
                || p.description.to_ascii_lowercase().contains(&q)
        })
        .collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let d = Sha256::digest(bytes);
    d.iter().map(|b| format!("{b:02x}")).collect()
}

/// `relative` against an index base (a folder path or an https URL).
pub fn resolve_url(base: &str, relative: &str) -> String {
    if relative.starts_with("https://")
        || relative.starts_with("http://")
        || Path::new(relative).is_absolute()
    {
        return relative.to_string();
    }
    if base.starts_with("https://") || base.starts_with("http://") {
        let dir = base.rsplit_once('/').map(|(d, _)| d).unwrap_or(base);
        format!("{dir}/{relative}")
    } else {
        Path::new(base)
            .join(relative.replace('/', "\\"))
            .display()
            .to_string()
    }
}

fn system32(exe: &str) -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    Path::new(&root).join("System32").join(exe)
}

async fn run(program: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = cmd
        .output()
        .await
        .map_err(|e| format!("{}: {e}", program.display()))?;
    if !out.status.success() {
        return Err(format!(
            "{} failed: {}",
            program
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(out.stdout)
}

/// Bytes of a local file or an https URL (Windows' curl.exe; https only).
pub async fn fetch(url: &str) -> Result<Vec<u8>, String> {
    if url.starts_with("https://") {
        run(
            &system32("curl.exe"),
            &[
                "-fsSL",
                "--proto",
                "=https",
                "--max-time",
                "120",
                "-A",
                "Opcode",
                url,
            ],
        )
        .await
    } else if url.starts_with("http://") {
        Err(format!("refusing a plain-http download: {url}"))
    } else {
        std::fs::read(url).map_err(|e| format!("{url}: {e}"))
    }
}

/// Install a registry entry into `store/<name>/<version>`.
pub async fn install(entry: &Entry, store: &Path, work: &Path) -> Result<PathBuf, String> {
    let dest = store.join(&entry.name).join(&entry.version);
    if dest.join("opcode-package.json").is_file() {
        return Ok(dest);
    }
    let tmp = dest.with_extension("partial");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
    match &entry.source {
        Source::Files(files) => {
            for f in files {
                if f.path.contains("..") || Path::new(&f.path).is_absolute() {
                    return Err(format!("unsafe path in package: {}", f.path));
                }
                let bytes = fetch(&resolve_url(&entry.index_base, &f.url)).await?;
                let got = sha256_hex(&bytes);
                if !f.sha256.eq_ignore_ascii_case(&got) {
                    return Err(format!(
                        "{}: SHA-256 mismatch (expected {}, got {got})",
                        f.path, f.sha256
                    ));
                }
                let target = tmp.join(f.path.replace('/', "\\"));
                std::fs::create_dir_all(target.parent().expect("has parent"))
                    .map_err(|e| e.to_string())?;
                std::fs::write(&target, bytes).map_err(|e| format!("{}: {e}", target.display()))?;
            }
        }
        Source::Archive { url, sha256, root } => {
            let bytes = fetch(&resolve_url(&entry.index_base, url)).await?;
            let got = sha256_hex(&bytes);
            if !sha256.is_empty() && !sha256.eq_ignore_ascii_case(&got) {
                return Err(format!(
                    "archive SHA-256 mismatch (expected {sha256}, got {got})"
                ));
            }
            std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
            let name = if url.ends_with(".zip") {
                "download.zip"
            } else {
                "download.tar.gz"
            };
            let archive = work.join(format!("{}-{}-{name}", entry.name, entry.version));
            std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
            let unpack = work.join(format!("{}-{}-unpack", entry.name, entry.version));
            let _ = std::fs::remove_dir_all(&unpack);
            std::fs::create_dir_all(&unpack).map_err(|e| e.to_string())?;
            run(
                &system32("tar.exe"),
                &[
                    "-xf",
                    &archive.display().to_string(),
                    "-C",
                    &unpack.display().to_string(),
                ],
            )
            .await?;
            let from = unpack.join(root.trim_end_matches('/').replace('/', "\\"));
            if !from.is_dir() {
                return Err(format!("archive has no folder {root}"));
            }
            let _ = std::fs::remove_dir_all(&tmp);
            std::fs::rename(&from, &tmp).map_err(|e| format!("moving {}: {e}", from.display()))?;
            let _ = std::fs::remove_dir_all(&unpack);
            let _ = std::fs::remove_file(&archive);
        }
    }
    let marker = serde_json::to_string_pretty(&Entry {
        index_base: String::new(),
        ..entry.clone()
    })
    .map_err(|e| e.to_string())?;
    std::fs::write(tmp.join("opcode-package.json"), marker).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::rename(&tmp, &dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    Ok(dest)
}

pub fn installed(store: &Path) -> Vec<Entry> {
    let mut out = vec![];
    for n in std::fs::read_dir(store).into_iter().flatten().flatten() {
        for v in std::fs::read_dir(n.path()).into_iter().flatten().flatten() {
            if let Ok(t) = std::fs::read_to_string(v.path().join("opcode-package.json"))
                && let Ok(e) = serde_json::from_str::<Entry>(&t)
            {
                out.push(e);
            }
        }
    }
    out
}

/// The helper CMake file written into projects (`cmake/OpcodeAsmPackages.cmake`).
pub const CMAKE_HELPER_PATH: &str = "cmake/OpcodeAsmPackages.cmake";
pub const CMAKE_HELPER: &str = r#"# Assembly packages from Opcode's asm registry (opcode.project.json -> asmPackages).
# Written by Opcode; keep it in version control. Packages live in a per-user
# store; Opcode installs missing ones with Packages -> Restore. Outside Opcode,
# set OPCODE_ASM_PACKAGES to the store folder if it is not the default.
if(NOT DEFINED OPCODE_ASM_PACKAGES)
  if(DEFINED ENV{OPCODE_ASM_PACKAGES})
    file(TO_CMAKE_PATH "$ENV{OPCODE_ASM_PACKAGES}" OPCODE_ASM_PACKAGES)
  else()
    file(TO_CMAKE_PATH "$ENV{LOCALAPPDATA}/Opcode/asm-packages" OPCODE_ASM_PACKAGES)
  endif()
endif()

# opcode_asm_package(<target> <name> <version> [INCLUDE dirs...] [LIBS files...])
function(opcode_asm_package target name version)
  cmake_parse_arguments(PKG "" "" "INCLUDE;LIBS" ${ARGN})
  set(root "${OPCODE_ASM_PACKAGES}/${name}/${version}")
  if(NOT EXISTS "${root}/opcode-package.json")
    message(FATAL_ERROR "Assembly package ${name} ${version} is not installed in ${root}. In Opcode: Packages -> Restore.")
  endif()
  foreach(dir IN LISTS PKG_INCLUDE)
    target_include_directories(${target} PRIVATE "${root}/${dir}")
  endforeach()
  foreach(lib IN LISTS PKG_LIBS)
    target_link_libraries(${target} PRIVATE "${root}/${lib}")
  endforeach()
endfunction()
"#;

/// CMake changes for using an installed entry in `target`.
pub fn cmake_use(entry: &Entry) -> CmakeUse {
    let mut line = format!(
        "opcode_asm_package({{target}} {} {}",
        entry.name, entry.version
    );
    if !entry.include.is_empty() {
        line.push_str(&format!(" INCLUDE {}", entry.include.join(" ")));
    }
    if !entry.libs.is_empty() {
        line.push_str(&format!(" LIBS {}", entry.libs.join(" ")));
    }
    line.push(')');
    let mut lines = vec![line];
    lines.extend(entry.cmake.iter().cloned());
    CmakeUse {
        setup: vec![format!("include({CMAKE_HELPER_PATH})")],
        target_lines: lines,
        note: (!entry.usage.is_empty()).then(|| entry.usage.clone()),
        ..Default::default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepo {
    pub full_name: String,
    pub description: String,
    pub url: String,
    pub stars: u64,
    pub license: Option<String>,
    pub default_branch: String,
    pub pushed_at: String,
    pub language: String,
}

/// GitHub's repository search, restricted to assembly repositories.
pub fn github_search_url(query: &str) -> String {
    let q: String = query
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c.to_string()
            } else {
                format!("%{:02X}", c as u32 & 0xff)
            }
        })
        .collect();
    format!(
        "https://api.github.com/search/repositories?q={q}+language:Assembly+language:%22Unix+Assembly%22&sort=stars&per_page=20"
    )
}

pub fn parse_github_search(text: &str) -> Result<Vec<GithubRepo>, String> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("GitHub: {e}"))?;
    if let Some(m) = v["message"].as_str() {
        return Err(format!("GitHub: {m}"));
    }
    Ok(v["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| GithubRepo {
            full_name: r["full_name"].as_str().unwrap_or("").to_string(),
            description: r["description"].as_str().unwrap_or("").to_string(),
            url: r["html_url"].as_str().unwrap_or("").to_string(),
            stars: r["stargazers_count"].as_u64().unwrap_or(0),
            license: r["license"]["spdx_id"]
                .as_str()
                .filter(|s| *s != "NOASSERTION")
                .map(str::to_string),
            default_branch: r["default_branch"].as_str().unwrap_or("main").to_string(),
            pushed_at: r["pushed_at"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(10)
                .collect(),
            language: r["language"].as_str().unwrap_or("").to_string(),
        })
        .collect())
}

pub async fn github_search(query: &str) -> Result<Vec<GithubRepo>, String> {
    let text = fetch(&github_search_url(query)).await?;
    parse_github_search(&String::from_utf8_lossy(&text))
}

/// An unvetted entry for a GitHub repository at its current default-branch
/// commit; include folders are guessed (`include`, `inc`, else the root).
pub async fn github_entry(full_name: &str) -> Result<Entry, String> {
    if !full_name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
        || full_name.matches('/').count() != 1
    {
        return Err(format!("not a repository name: {full_name}"));
    }
    let meta: serde_json::Value =
        serde_json::from_slice(&fetch(&format!("https://api.github.com/repos/{full_name}")).await?)
            .map_err(|e| format!("GitHub: {e}"))?;
    let branch = meta["default_branch"].as_str().unwrap_or("main");
    let commit: serde_json::Value = serde_json::from_slice(
        &fetch(&format!(
            "https://api.github.com/repos/{full_name}/commits/{branch}"
        ))
        .await?,
    )
    .map_err(|e| format!("GitHub: {e}"))?;
    let sha = commit["sha"]
        .as_str()
        .ok_or("GitHub: no commit")?
        .to_string();
    let repo = full_name.split('/').nth(1).unwrap_or(full_name);
    Ok(Entry {
        name: format!("github.{}", full_name.replace('/', ".")),
        version: sha[..12].to_string(),
        description: meta["description"].as_str().unwrap_or("").to_string(),
        assembler: "unknown".into(),
        license: meta["license"]["spdx_id"]
            .as_str()
            .unwrap_or("unknown")
            .to_string(),
        homepage: meta["html_url"].as_str().unwrap_or("").to_string(),
        source: Source::Archive {
            url: format!("https://codeload.github.com/{full_name}/tar.gz/{sha}"),
            sha256: String::new(),
            root: format!("{repo}-{sha}"),
        },
        include: vec![],
        unvetted: true,
        ..Default::default()
    })
}

/// After installing an unvetted package: include folders that exist.
pub fn guess_includes(root: &Path) -> Vec<String> {
    let found: Vec<String> = ["include", "inc", "macros"]
        .iter()
        .filter(|d| root.join(d).is_dir())
        .map(|d| d.to_string())
        .collect();
    if found.is_empty() {
        vec![".".into()]
    } else {
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_and_search() {
        let idx = parse_index(
            r#"{ "version": 1, "packages": [
              { "name": "opcode-gas-win64", "version": "1.0.0", "description": "SEH macros", "assembler": "gas", "syntax": "both",
                "arch": ["x64"], "license": "MIT", "source": { "files": [{ "path": "include/a.inc", "url": "p/a.inc", "sha256": "00" }] },
                "include": ["include"] },
              { "name": "nasmx", "version": "1.4", "description": "NASM macros", "assembler": "nasm", "arch": ["x64","x86"], "license": "BSD-2-Clause",
                "source": { "archive": { "url": "https://codeload.github.com/x/y/tar.gz/abc", "sha256": "11", "root": "y-abc/" } }, "include": ["inc"] }
            ] }"#,
            r"C:\reg",
        )
        .unwrap();
        assert_eq!(search(&idx.packages, "", None).len(), 2);
        assert_eq!(
            search(&idx.packages, "seh", None)[0].name,
            "opcode-gas-win64"
        );
        assert_eq!(search(&idx.packages, "", Some("nasm"))[0].name, "nasmx");
        assert_eq!(idx.packages[0].index_base, r"C:\reg");
        assert!(matches!(idx.packages[1].source, Source::Archive { .. }));
    }

    #[test]
    fn urls_and_hashes() {
        assert_eq!(
            resolve_url(r"C:\reg", "packages/a.inc"),
            r"C:\reg\packages\a.inc"
        );
        assert_eq!(
            resolve_url("https://x.org/reg/index.json", "p/a.inc"),
            "https://x.org/reg/p/a.inc"
        );
        assert_eq!(resolve_url("C:\\reg", "https://y.org/z"), "https://y.org/z");
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[tokio::test]
    async fn installs_files_and_rejects_bad_hashes() {
        let base = std::env::temp_dir().join(format!("opcode-asm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("reg/p")).unwrap();
        std::fs::write(base.join("reg/p/a.inc"), b"%define X 1\n").unwrap();
        let good = sha256_hex(b"%define X 1\n");
        let entry = |sha: &str| Entry {
            name: "t".into(),
            version: "1".into(),
            assembler: "nasm".into(),
            license: "MIT".into(),
            source: Source::Files(vec![FileSource {
                path: "inc/a.inc".into(),
                url: "p/a.inc".into(),
                sha256: sha.into(),
            }]),
            include: vec!["inc".into()],
            index_base: base.join("reg").display().to_string(),
            ..Default::default()
        };
        let store = base.join("store");
        assert!(
            install(&entry("00"), &store, &base.join("w"))
                .await
                .unwrap_err()
                .contains("SHA-256 mismatch")
        );
        assert!(
            !store.join("t/1").exists(),
            "nothing installed on a bad hash"
        );
        let dest = install(&entry(&good), &store, &base.join("w"))
            .await
            .unwrap();
        assert!(dest.join("inc/a.inc").is_file());
        assert_eq!(installed(&store)[0].name, "t");
        let u = cmake_use(&entry(&good));
        assert_eq!(
            u.target_lines[0],
            "opcode_asm_package({target} t 1 INCLUDE inc)"
        );
        let bad = Entry {
            source: Source::Files(vec![FileSource {
                path: "../x".into(),
                url: "p/a.inc".into(),
                sha256: good.clone(),
            }]),
            name: "u".into(),
            ..entry(&good)
        };
        assert!(
            install(&bad, &store, &base.join("w"))
                .await
                .unwrap_err()
                .contains("unsafe path")
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn github_search_parsing() {
        let r = parse_github_search(r#"{ "items": [{ "full_name": "thlorenz/nasmx", "description": "NASMX", "html_url": "https://github.com/thlorenz/nasmx",
            "stargazers_count": 29, "license": { "spdx_id": "NOASSERTION" }, "default_branch": "master", "pushed_at": "2015-04-02T00:00:00Z", "language": "Assembly" }] }"#).unwrap();
        assert_eq!(r[0].full_name, "thlorenz/nasmx");
        assert_eq!(r[0].license, None, "NOASSERTION is not a license");
        assert_eq!(r[0].pushed_at, "2015-04-02");
        assert!(
            parse_github_search(r#"{ "message": "API rate limit exceeded" }"#)
                .unwrap_err()
                .contains("rate limit")
        );
        assert!(github_search_url("win64 macros").contains("q=win64%20macros+language:Assembly"));
    }
}
