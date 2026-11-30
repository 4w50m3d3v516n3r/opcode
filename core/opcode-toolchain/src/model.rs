//! Declarative toolchain contributions (`contributes.toolchains`, ADR-009).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub tools: Vec<ToolDef>,
    #[serde(default)]
    pub probes: Vec<ProbeDef>,
    /// `cmakeToolchainFile()`: CMake variables written into the generated
    /// toolchain file, e.g. `CMAKE_C_COMPILER: "${tool:gcc}"`. Entries whose
    /// tools are missing or skipped are left out.
    #[serde(default)]
    pub cmake: BTreeMap<String, String>,
    /// `problemMatchers()`: compiler/assembler/linker output → Problems.
    #[serde(default)]
    pub problem_matchers: Vec<ProblemMatcherDef>,
    /// `defaultFlags(config)`: flags per language (`c`, `cpp`, `gas`, `nasm`,
    /// `link`) and configuration (`Debug`, `Release`, ...; `*` = all).
    #[serde(default)]
    pub default_flags: BTreeMap<String, BTreeMap<String, Vec<String>>>,
}

/// One line-based problem matcher (spec section 6, "Output & problems").
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemMatcherDef {
    pub id: String,
    /// Matched against each output line.
    pub regex: String,
    /// Capture group numbers.
    pub file: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<usize>,
    /// Group with the severity word (`error`, `warning`, `note`, `fatal error`, ...).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<usize>,
    /// Used when there is no severity group (or it does not match a known word).
    #[serde(default = "default_severity")]
    pub default_severity: String,
    pub message: usize,
    /// Shown as the Problems source (`gcc`, `ld`, `nasm`, ...).
    pub source: String,
}

fn default_severity() -> String {
    "error".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDef {
    pub id: String,
    pub name: String,
    /// Executable name without `.exe`.
    pub exe: String,
    #[serde(default = "default_version_args")]
    pub version_args: Vec<String>,
    /// First capture group is the version.
    #[serde(default = "default_version_regex")]
    pub version_regex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_version: Option<String>,
    /// MSYS2 package, `{prefix}` = `mingw-w64-ucrt-x86_64` / `mingw-w64-i686`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msys2_package: Option<String>,
    #[serde(default = "yes")]
    pub required: bool,
    /// Also look in these folders (variables: `${programFiles}`, `${localAppData}`).
    #[serde(default)]
    pub extra_locations: Vec<String>,
}

fn default_version_args() -> Vec<String> {
    vec!["--version".into()]
}
fn default_version_regex() -> String {
    r"(\d+\.\d+(?:\.\d+)?)".into()
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeDef {
    pub id: String,
    pub title: String,
    /// Tools (by id, from any toolchain) this probe needs; it is skipped with a
    /// clear reason if one is missing or skipped.
    #[serde(default)]
    pub requires: Vec<String>,
    /// Architectures (`x64`, `x86`) this probe applies to; empty = all.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub arch: Vec<String>,
    /// Files written into the scratch folder before the steps run.
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    pub steps: Vec<ProbeStep>,
    /// Special probe implemented by the core (`dap-handshake`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builtin: Option<String>,
    /// Ordered hints: the first whose pattern matches the failure output wins.
    #[serde(default)]
    pub hints: Vec<FailureHint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeStep {
    /// Program and arguments; `${tool:<id>}` and `${dir}` are substituted.
    pub run: Vec<String>,
    /// Required substring of stdout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect_stdout: Option<String>,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
}

impl ProbeDef {
    pub fn applies_to(&self, arch: &str) -> bool {
        self.arch.is_empty() || self.arch.iter().any(|a| a == arch)
    }
}

fn default_timeout() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureHint {
    /// Regex matched against stderr + stdout of the failing step.
    pub pattern: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix: Option<Fix>,
}

/// An action the setup wizard can offer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Fix {
    /// Install (or upgrade) MSYS2 packages for these tool ids.
    InstallTools { tools: Vec<String> },
    /// Let the user point at an executable or folder for a tool.
    PickPath { tool: String },
    /// Re-run detection.
    Redetect,
}
