//! `toolchains.json`: the validated configuration (ADR-009 §4).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::detect::{EnvReport, ToolStatus};
use crate::env::Environment;
use crate::probe::{ProbeResult, ProbeStatus};

/// v1 held one environment; v2 holds one validated environment per
/// architecture (Q24). v1 files are migrated on load.
pub const FORMAT_VERSION: u32 = 2;

/// Architecture (`x64`, `x86`) → its validated configuration.
pub type Configs = BTreeMap<String, ToolchainConfig>;

#[derive(Serialize, Deserialize)]
struct FileV2 {
    version: u32,
    configs: Configs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigStatus {
    Ready,
    Incomplete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    pub size: u64,
    pub modified_ms: u64,
}

impl Fingerprint {
    pub fn of(path: &Path) -> Option<Self> {
        let m = std::fs::metadata(path).ok()?;
        let modified_ms = m
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        Some(Self {
            size: m.len(),
            modified_ms,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEntry {
    pub path: PathBuf,
    pub version: Option<String>,
    pub fingerprint: Option<Fingerprint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    /// "x64", "x86"
    pub architectures: Vec<String>,
    /// Default syntax for new GAS templates: "intel" or "att".
    pub gas_syntax: String,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            architectures: vec!["x64".into()],
            gas_syntax: "intel".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeSummary {
    pub id: String,
    pub ok: bool,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainConfig {
    pub version: u32,
    pub status: ConfigStatus,
    pub environment: Environment,
    pub tools: BTreeMap<String, ToolEntry>,
    pub skipped: Vec<String>,
    pub preferences: Preferences,
    pub validated_at_ms: u64,
    pub probes: Vec<ProbeSummary>,
}

impl ToolchainConfig {
    /// Tool id → executable path, for probes, builds and language servers.
    pub fn tool_paths(&self) -> BTreeMap<String, PathBuf> {
        self.tools
            .iter()
            .map(|(k, v)| (k.clone(), v.path.clone()))
            .collect()
    }

    /// Folders of tools that live outside the environment (overrides).
    pub fn extra_dirs(&self) -> Vec<PathBuf> {
        let env_bins = self.environment.bin_dirs();
        let mut dirs = Vec::new();
        for t in self.tools.values() {
            if let Some(d) = t.path.parent()
                && !env_bins.iter().any(|b| b == d)
                && !dirs.iter().any(|x: &PathBuf| x == d)
            {
                dirs.push(d.to_path_buf());
            }
        }
        dirs
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum QuickStatus {
    NotConfigured,
    Ready,
    Incomplete,
    /// Something changed since validation (a tool moved, was updated or removed).
    Stale {
        changed: Vec<String>,
    },
}

pub fn load(path: &Path) -> Configs {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Configs::new();
    };
    let text = text.trim_start_matches('\u{feff}');
    if let Ok(f) = serde_json::from_str::<FileV2>(text)
        && f.version == FORMAT_VERSION
    {
        return f.configs;
    }
    // v1: a single configuration.
    match serde_json::from_str::<ToolchainConfig>(text) {
        Ok(mut cfg) if cfg.version == 1 => {
            cfg.version = FORMAT_VERSION;
            Configs::from([(cfg.environment.arch().to_string(), cfg)])
        }
        _ => Configs::new(),
    }
}

pub fn save(path: &Path, configs: &Configs) -> std::io::Result<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = path.with_extension("json.tmp");
    let file = FileV2 {
        version: FORMAT_VERSION,
        configs: configs.clone(),
    };
    std::fs::write(&tmp, serde_json::to_vec_pretty(&file)?)?;
    std::fs::rename(&tmp, path)
}

/// Cheap startup check: every tool still exists with the same size and mtime.
pub fn quick_check(cfg: Option<&ToolchainConfig>) -> QuickStatus {
    let Some(cfg) = cfg else {
        return QuickStatus::NotConfigured;
    };
    let changed: Vec<String> = cfg
        .tools
        .iter()
        .filter(|(_, t)| Fingerprint::of(&t.path) != t.fingerprint)
        .map(|(id, _)| id.clone())
        .collect();
    if !changed.is_empty() {
        return QuickStatus::Stale { changed };
    }
    match cfg.status {
        ConfigStatus::Ready => QuickStatus::Ready,
        ConfigStatus::Incomplete => QuickStatus::Incomplete,
    }
}

/// Build the configuration from a detection report and probe results.
/// `Ready` only if every required, non-skipped tool was found and every
/// non-skipped probe passed (spec §5: never persist unvalidated as ready).
pub fn build_config(
    report: &EnvReport,
    probes: &[ProbeResult],
    skipped: &[String],
    preferences: Preferences,
    now_ms: u64,
) -> ToolchainConfig {
    let mut tools = BTreeMap::new();
    for t in &report.tools {
        if t.status == ToolStatus::Found
            && let Some(p) = &t.path
        {
            tools.insert(
                t.id.clone(),
                ToolEntry {
                    path: p.clone(),
                    version: t.version.clone(),
                    fingerprint: Fingerprint::of(p),
                },
            );
        }
    }
    let tools_ok = report
        .tools
        .iter()
        .all(|t| !t.required || skipped.contains(&t.id) || t.status == ToolStatus::Found);
    let probes_ok = !probes.is_empty() && probes.iter().all(|p| p.status != ProbeStatus::Failed);
    ToolchainConfig {
        version: FORMAT_VERSION,
        status: if tools_ok && probes_ok {
            ConfigStatus::Ready
        } else {
            ConfigStatus::Incomplete
        },
        environment: report.environment.clone(),
        tools,
        skipped: skipped.to_vec(),
        preferences,
        validated_at_ms: now_ms,
        probes: probes
            .iter()
            .map(|p| ProbeSummary {
                id: p.id.clone(),
                ok: p.status == ProbeStatus::Passed,
                duration_ms: p.duration_ms,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::ToolReport;
    use crate::env::Subsystem;

    fn tool(id: &str, path: Option<PathBuf>, status: ToolStatus, required: bool) -> ToolReport {
        ToolReport {
            id: id.into(),
            name: id.into(),
            toolchain: "t".into(),
            required,
            path,
            version: Some("1.0".into()),
            status,
            source: None,
            package: None,
        }
    }

    fn probe(id: &str, status: ProbeStatus) -> ProbeResult {
        ProbeResult {
            id: id.into(),
            title: id.into(),
            status,
            steps: vec![],
            hint: None,
            fix: None,
            duration_ms: 1,
        }
    }

    fn report(tools: Vec<ToolReport>) -> EnvReport {
        EnvReport {
            environment: Environment::msys2(Path::new(r"C:\msys64"), Subsystem::Ucrt64),
            tools,
            missing_required: 0,
            can_install: true,
        }
    }

    #[test]
    fn ready_only_when_everything_required_passed() {
        let exe = std::env::current_exe().unwrap();
        let r = report(vec![
            tool("gcc", Some(exe.clone()), ToolStatus::Found, true),
            tool("nasm", None, ToolStatus::Missing, true),
        ]);
        let cfg = build_config(
            &r,
            &[probe("c", ProbeStatus::Passed)],
            &[],
            Preferences::default(),
            1,
        );
        assert_eq!(
            cfg.status,
            ConfigStatus::Incomplete,
            "missing required tool"
        );
        let cfg = build_config(
            &r,
            &[probe("c", ProbeStatus::Passed)],
            &["nasm".into()],
            Preferences::default(),
            1,
        );
        assert_eq!(
            cfg.status,
            ConfigStatus::Ready,
            "explicitly skipped is fine"
        );
        let cfg = build_config(
            &r,
            &[probe("c", ProbeStatus::Failed)],
            &["nasm".into()],
            Preferences::default(),
            1,
        );
        assert_eq!(cfg.status, ConfigStatus::Incomplete, "a failed probe");
        let cfg = build_config(&r, &[], &["nasm".into()], Preferences::default(), 1);
        assert_eq!(
            cfg.status,
            ConfigStatus::Incomplete,
            "never ready without probes"
        );
    }

    #[test]
    fn saves_loads_and_detects_changes() {
        let dir = std::env::temp_dir().join(format!("opcode-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("tool.exe");
        std::fs::write(&exe, "v1").unwrap();
        let r = report(vec![tool(
            "gcc",
            Some(exe.clone()),
            ToolStatus::Found,
            true,
        )]);
        let cfg = build_config(
            &r,
            &[probe("c", ProbeStatus::Passed)],
            &[],
            Preferences::default(),
            1,
        );
        let file = dir.join("toolchains.json");
        save(&file, &Configs::from([("x64".into(), cfg.clone())])).unwrap();
        let loaded = load(&file).remove("x64").unwrap();
        assert_eq!(quick_check(Some(&loaded)), QuickStatus::Ready);
        std::fs::write(&exe, "version two").unwrap(); // updated tool
        assert_eq!(
            quick_check(Some(&loaded)),
            QuickStatus::Stale {
                changed: vec!["gcc".into()]
            }
        );
        assert_eq!(quick_check(None), QuickStatus::NotConfigured);
    }

    #[test]
    fn migrates_v1_files_by_architecture() {
        let dir = std::env::temp_dir().join(format!("opcode-store-v1-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = build_config(&report(vec![]), &[], &[], Preferences::default(), 1);
        cfg.version = 1;
        let file = dir.join("toolchains.json");
        std::fs::write(&file, serde_json::to_vec(&cfg).unwrap()).unwrap();
        let loaded = load(&file);
        assert_eq!(loaded.keys().collect::<Vec<_>>(), vec!["x64"]);
        assert_eq!(loaded["x64"].version, FORMAT_VERSION);
        std::fs::write(&file, "{ not json").unwrap();
        assert!(load(&file).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
