//! Toolchains (ADR-009): declarative definitions from plugins, environment
//! detection, validation probes, and the persisted configuration.

pub mod detect;
pub mod env;
pub mod model;
pub mod probe;
pub mod proc;
pub mod store;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use detect::{EnvReport, ToolStatus};
use model::ToolchainDef;
use probe::{ProbeContext, ProbeResult};

/// Usable tools of a report (found and not skipped), tool id → path.
pub fn usable_tools(report: &EnvReport, skipped: &[String]) -> BTreeMap<String, PathBuf> {
    report
        .tools
        .iter()
        .filter(|t| t.status == ToolStatus::Found && !skipped.contains(&t.id))
        .filter_map(|t| t.path.clone().map(|p| (t.id.clone(), p)))
        .collect()
}

/// Run every probe of every toolchain in order, reporting each result as it finishes.
pub async fn validate(
    defs: &[ToolchainDef],
    report: &EnvReport,
    skipped: &[String],
    work: &Path,
    mut on_result: impl FnMut(&ProbeResult),
) -> Vec<ProbeResult> {
    let tools = usable_tools(report, skipped);
    let ctx = ProbeContext {
        env: &report.environment,
        tools: &tools,
        skipped,
        work,
    };
    let mut results = Vec::new();
    for tc in defs {
        for p in tc
            .probes
            .iter()
            .filter(|p| p.applies_to(report.environment.arch()))
        {
            let r = probe::run_probe(p, &ctx).await;
            on_result(&r);
            results.push(r);
        }
    }
    results
}
