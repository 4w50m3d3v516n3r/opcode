//! Spec section 8: "Every entry must be verified to assemble with its
//! assembler and link with GCC/ld." For each registry entry: install it
//! (download + SHA-256), assemble and link its sample in `registry/tests/`,
//! run it, compare the output.
//!
//! Ignored by default (needs MSYS2 UCRT64 with NASM and GCC, and network for
//! third-party archives):
//!   cargo test -p opcode-pkg --test registry -- --ignored --nocapture

use std::path::{Path, PathBuf};
use std::process::Command;

use opcode_pkg::asm::{self, Entry};

const BIN: &str = r"C:\msys64\ucrt64\bin";

fn registry() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../registry")
}

fn run(dir: &Path, program: &Path, args: &[String]) -> (bool, String) {
    let out = Command::new(program)
        .args(args)
        .current_dir(dir)
        .env(
            "PATH",
            format!("{BIN};{}", std::env::var("PATH").unwrap_or_default()),
        )
        .output()
        .unwrap_or_else(|e| panic!("{}: {e}", program.display()));
    (
        out.status.success(),
        format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        ),
    )
}

async fn verify(entry: &Entry, store: &Path, work: &Path) -> Result<String, String> {
    let root = asm::install(entry, store, work).await?;
    let sample_dir = registry().join("tests").join(&entry.name);
    let dir = work.join(&entry.name);
    std::fs::create_dir_all(&dir).unwrap();
    let includes: Vec<String> = entry
        .include
        .iter()
        .map(|i| format!("-I{}\\", root.join(i.replace('/', "\\")).display()))
        .collect();
    let exe = dir.join("sample.exe");
    let expected =
        std::fs::read_to_string(sample_dir.join("expected.txt")).map_err(|e| e.to_string())?;
    match entry.assembler.as_str() {
        "nasm" => {
            let obj = dir.join("sample.obj");
            let mut args = vec!["-f".to_string(), "win64".to_string()];
            args.extend(includes);
            // The entry's CMake lines may pass NASM flags (generator expression).
            for l in &entry.cmake {
                if let Some(i) = l.find("ASM_NASM>:") {
                    args.push(l[i + 10..].trim_end_matches(">)").to_string());
                }
            }
            args.extend([
                sample_dir.join("main.asm").display().to_string(),
                "-o".into(),
                obj.display().to_string(),
            ]);
            let (ok, out) = run(&dir, &Path::new(BIN).join("nasm.exe"), &args);
            if !ok {
                return Err(format!("nasm failed:\n{out}"));
            }
            if !out.trim().is_empty() {
                return Err(format!("nasm warnings:\n{out}"));
            }
            let (ok, out) = run(
                &dir,
                &Path::new(BIN).join("gcc.exe"),
                &[
                    obj.display().to_string(),
                    "-o".into(),
                    exe.display().to_string(),
                ],
            );
            if !ok {
                return Err(format!("link failed:\n{out}"));
            }
        }
        "gas" => {
            let mut args = includes;
            args.extend([
                sample_dir.join("main.S").display().to_string(),
                "-o".into(),
                exe.display().to_string(),
            ]);
            let (ok, out) = run(&dir, &Path::new(BIN).join("gcc.exe"), &args);
            if !ok {
                return Err(format!("gcc failed:\n{out}"));
            }
        }
        other => return Err(format!("unknown assembler {other}")),
    }
    let (ok, out) = run(&dir, &exe, &[]);
    if !ok || out.trim() != expected.trim() {
        return Err(format!("sample output {out:?}, expected {expected:?}"));
    }
    Ok(out.trim().to_string())
}

/// Runs everywhere (no toolchain, no network): the bundled index is valid,
/// every first-party file's SHA-256 matches the file in the repository (run
/// `python registry/build-index.py` after editing a package), and every
/// entry has a license, a verification record and a sample.
#[test]
fn bundled_index_matches_the_repository() {
    let reg = registry();
    let text = std::fs::read_to_string(reg.join("index.json")).unwrap();
    let idx = asm::parse_index(&text, &reg.display().to_string()).unwrap();
    for e in &idx.packages {
        assert!(!e.license.is_empty(), "{}: license", e.name);
        assert!(e.verified.is_some(), "{}: verified", e.name);
        assert!(
            reg.join("tests")
                .join(&e.name)
                .join("expected.txt")
                .is_file(),
            "{}: sample",
            e.name
        );
        match &e.source {
            asm::Source::Files(files) => {
                for f in files {
                    let bytes = std::fs::read(reg.join(&f.url))
                        .unwrap_or_else(|_| panic!("{}: {}", e.name, f.url));
                    assert_eq!(
                        asm::sha256_hex(&bytes),
                        f.sha256,
                        "{}: {} (run registry/build-index.py)",
                        e.name,
                        f.url
                    );
                }
            }
            asm::Source::Archive { url, sha256, .. } => {
                assert!(url.starts_with("https://"), "{}: https archive", e.name);
                assert_eq!(sha256.len(), 64, "{}: pinned SHA-256", e.name);
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn every_registry_entry_installs_assembles_links_and_runs() {
    let reg = registry();
    let text = std::fs::read_to_string(reg.join("index.json")).unwrap();
    let idx = asm::parse_index(&text, &reg.display().to_string()).unwrap();
    assert!(idx.packages.len() >= 3);
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/registry-acceptance");
    let _ = std::fs::remove_dir_all(&base);
    let (store, work) = (base.join("store"), base.join("work"));
    let mut failed = vec![];
    for e in &idx.packages {
        assert!(
            !e.license.is_empty() && e.license != "unknown",
            "{}: license",
            e.name
        );
        assert!(e.verified.is_some(), "{}: verified", e.name);
        assert!(
            registry().join("tests").join(&e.name).is_dir(),
            "{}: sample",
            e.name
        );
        match verify(e, &store, &work).await {
            Ok(out) => println!("ok   {} {} ({}) → {out}", e.name, e.version, e.license),
            Err(err) => {
                println!("FAIL {} {}\n{err}", e.name, e.version);
                failed.push(e.name.clone());
            }
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}
