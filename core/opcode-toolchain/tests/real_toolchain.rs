//! Runs the bundled toolchain definitions against the real machine.
//! Ignored by default (needs an installed toolchain):
//!   cargo test -p opcode-toolchain --test real_toolchain -- --ignored --nocapture
//! `OPCODE_TEST_MSYS2_ROOT` restricts detection to one MSYS2 root (used for the
//! isolated clean-install run); `OPCODE_TEST_ARCH=x86` validates the MINGW32
//! environment instead of UCRT64.

use std::path::{Path, PathBuf};

use opcode_toolchain::detect::{self, Hints, ToolStatus};
use opcode_toolchain::model::ToolchainDef;
use opcode_toolchain::probe::ProbeStatus;

fn bundled_defs() -> Vec<ToolchainDef> {
    let plugins = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let mut defs = Vec::new();
    for entry in std::fs::read_dir(plugins).unwrap().flatten() {
        let Ok(text) = std::fs::read_to_string(entry.path().join("plugin.json")) else {
            continue;
        };
        let manifest: serde_json::Value = serde_json::from_str(&text).unwrap();
        if let Some(t) = manifest["contributes"].get("toolchains") {
            defs.extend(serde_json::from_value::<Vec<ToolchainDef>>(t.clone()).unwrap());
        }
    }
    defs.sort_by(|a, b| a.id.cmp(&b.id));
    defs
}

#[tokio::test]
#[ignore]
async fn detects_and_validates_the_installed_toolchain() {
    let defs = bundled_defs();
    let arch = std::env::var("OPCODE_TEST_ARCH").unwrap_or_else(|_| "x64".into());
    let mut hints = match std::env::var_os("OPCODE_TEST_MSYS2_ROOT") {
        Some(root) => Hints {
            msys2_roots: vec![PathBuf::from(root)],
            search_defaults: false,
            ..Default::default()
        },
        None => Hints {
            search_defaults: true,
            ..Default::default()
        },
    };
    hints.include_x86 = arch == "x86";
    let reports: Vec<_> = detect::detect(&defs, &hints)
        .await
        .into_iter()
        .filter(|r| r.environment.arch() == arch)
        .collect();
    assert!(!reports.is_empty(), "no environment found");
    for r in &reports {
        println!(
            "{} — missing required: {}",
            r.environment.label, r.missing_required
        );
    }
    let best = &reports[0];
    println!("\nusing {}", best.environment.label);
    for t in &best.tools {
        println!(
            "  {:<8} {:<10} {:?} {}",
            t.id,
            t.version.as_deref().unwrap_or("-"),
            t.status,
            t.path
                .as_ref()
                .map(|p| p.display().to_string())
                .unwrap_or_default()
        );
    }
    let skipped: Vec<String> = best
        .tools
        .iter()
        .filter(|t| t.status != ToolStatus::Found)
        .map(|t| t.id.clone())
        .collect();
    let work = std::env::temp_dir().join(format!("opcode-real-probes-{}", std::process::id()));
    let results = opcode_toolchain::validate(&defs, best, &skipped, &work, |r| {
        println!(
            "  [{:?}] {} ({} ms){}",
            r.status,
            r.title,
            r.duration_ms,
            r.hint
                .as_ref()
                .map(|h| format!(" — {h}"))
                .unwrap_or_default()
        );
        if r.status == ProbeStatus::Failed {
            for s in &r.steps {
                println!(
                    "      $ {}\n      exit {:?}\n      {}",
                    s.command,
                    s.code,
                    s.stderr.trim()
                );
            }
        }
    })
    .await;
    let failed: Vec<_> = results
        .iter()
        .filter(|r| r.status == ProbeStatus::Failed)
        .map(|r| r.id.clone())
        .collect();
    assert!(failed.is_empty(), "failed probes: {failed:?}");
}
