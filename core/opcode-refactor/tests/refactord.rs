//! The real `opcode-refactord` (built by `npm run build:refactord --
//! --testing`): supervision, the overlay VFS, per-configuration compile
//! databases and GCC's headers. Skipped when the engine is not built, unless
//! `OPCODE_REFACTORD_REQUIRED=1`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use opcode_refactor::engine::{Engine, EngineConfig, EngineError, LLVM_MAJOR};
use serde_json::{Value, json};

/// GCC for the compile databases: `OPCODE_MSYS2_BIN`, as in the golden tests.
fn bin() -> String {
    std::env::var("OPCODE_MSYS2_BIN").unwrap_or_else(|_| r"C:\msys64\ucrt64\bin".to_string())
}

fn exe() -> Option<PathBuf> {
    let p = std::env::var_os("OPCODE_REFACTORD")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../target/refactord-testing/opcode-refactord.exe")
        });
    if p.is_file() {
        return Some(p);
    }
    assert!(
        std::env::var_os("OPCODE_REFACTORD_REQUIRED").is_none(),
        "{} is not built",
        p.display()
    );
    eprintln!(
        "skipped: {} is not built (npm run build:refactord -- --testing)",
        p.display()
    );
    None
}

fn engine(exe: PathBuf) -> Engine {
    let mut c = EngineConfig::new(exe);
    c.backoff = vec![Duration::from_millis(100)];
    Engine::new(c)
}

struct Project(PathBuf);
impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A folder with `main.cpp` and a compile database for preset `x64-debug`.
fn project(name: &str, main: &str) -> (Project, PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("opcode-refactord-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let db_dir = root.join("build").join("x64-debug");
    std::fs::create_dir_all(&db_dir).unwrap();
    let file = root.join("main.cpp");
    std::fs::write(&file, main).unwrap();
    let db = json!([{
        "directory": root,
        "file": file,
        "arguments": [format!(r"{}\g++.exe", bin()), "-std=c++17", "-DOPCODE_DB_DEFINE=1", "-c", "main.cpp"],
    }]);
    let db_path = db_dir.join("compile_commands.json");
    std::fs::write(&db_path, db.to_string()).unwrap();
    (Project(root), file, db_path)
}

fn errors(r: &Value) -> Vec<String> {
    r["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|d| d["severity"] == "error")
        .map(|d| d["message"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn parses_with_overlays_gcc_headers_and_the_configs_database() {
    let Some(exe) = exe() else { return };
    let e = engine(exe);
    // OPCODE_DB_DEFINE comes only from the database: it proves the command was used.
    let src = "#include <cstdio>\n#include <string>\n#if !OPCODE_DB_DEFINE\n#error no database\n#endif\nint main() { std::string s = \"x\"; std::printf(\"%s\", s.c_str()); }\n";
    let (_p, file, db) = project("check", src);
    let loaded = e
        .request(
            "compileDatabases/load",
            json!({"databases": [{"config": "x64-debug", "path": db}]}),
        )
        .await
        .unwrap();
    assert_eq!(loaded["x64-debug"]["files"], 1, "{loaded}");
    assert_eq!(
        e.status().llvm_version.unwrap().split('.').next(),
        Some(LLVM_MAJOR.to_string().as_str())
    );

    let check = |overlays: Value| {
        e.request(
            "document/check",
            json!({"file": file, "config": "x64-debug", "overlays": overlays}),
        )
    };
    let r = check(json!([])).await.unwrap();
    assert_eq!(errors(&r), Vec::<String>::new(), "{r}");

    // The unsaved text wins over the file on disk; nothing is written.
    let broken = src.replace("std::string s", "std::strin s");
    let r = check(json!([{"path": file, "text": broken}]))
        .await
        .unwrap();
    let errs = errors(&r);
    assert!(errs.iter().any(|m| m.contains("strin")), "{r}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), src);
    assert_eq!(
        r["diagnostics"][0]["path"]
            .as_str()
            .map(|p| p.to_lowercase().ends_with("main.cpp")),
        Some(true)
    );
    e.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn catches_the_namespace_clangd_drops_when_expanding_auto() {
    // The golden case expand-auto-namespaced: clangd 22 writes `Point` for
    // `geo::Point`. The pre-apply check must report it.
    let Some(exe) = exe() else { return };
    let e = engine(exe);
    let before = "namespace geo { struct Point { int x; }; Point origin() { return {1}; } }\nint main() { auto p = geo::origin(); return p.x; }\n";
    let (_p, file, db) = project("auto", before);
    let after = before.replace("auto p", "Point p");
    let r = e
        .request(
            "document/check",
            json!({"file": file, "compileDatabase": db, "config": "x64-debug", "overlays": [{"path": file, "text": after}]}),
        )
        .await
        .unwrap();
    assert!(errors(&r).iter().any(|m| m.contains("Point")), "{r}");
    e.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn survives_being_killed_mid_request_and_cancels() {
    let Some(exe) = exe() else { return };
    let e = Arc::new(engine(exe));
    let e2 = e.clone();
    let long = tokio::spawn(async move { e2.request("debug/sleep", json!({"ms": 20_000})).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    e.kill().await;
    let r = tokio::time::timeout(Duration::from_secs(5), long)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(r, Err(EngineError::Stopped));
    assert_eq!(
        e.request("debug/sleep", json!({"ms": 1})).await.unwrap()["slept"],
        1
    );
    assert_eq!(e.status().starts, 2);

    // A dropped request is cancelled in the engine: the next answer is quick.
    let _ = tokio::time::timeout(
        Duration::from_millis(200),
        e.request("debug/sleep", json!({"ms": 10_000})),
    )
    .await;
    let t = std::time::Instant::now();
    e.request("debug/sleep", json!({"ms": 1})).await.unwrap();
    assert!(
        t.elapsed() < Duration::from_secs(3),
        "cancel did not stop the sleep: {:?}",
        t.elapsed()
    );

    // A crash is an exit like any other.
    assert_eq!(
        e.request("debug/crash", json!({})).await,
        Err(EngineError::Stopped)
    );
    assert!(e.request("debug/sleep", json!({"ms": 1})).await.is_ok());
    e.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn describes_which_pointer_parameters_can_become_const() {
    // ADR-025: `const T *` only where no definition writes through the
    // pointer, it does not escape to a non-const pointer, and the type is
    // written as one level of pointer.
    let Some(exe) = exe() else { return };
    let e = engine(exe);
    let src = r#"#include <cstring>
typedef int *IntPtr;
void sink(int *p);
int f(int *read, int *written, char *escapes, const int *already, int **twice, IntPtr typed, int *passed) {
  *written = *read;
  sink(passed);
  return (int)std::strlen(escapes) + *already + **twice + *typed;
}
void sink(int *p) { *p = 0; }
"#;
    let (_p, file, db) = project("constptr", src);
    e.request(
        "compileDatabases/load",
        json!({"databases": [{"config": "x64-debug", "path": db}]}),
    )
    .await
    .unwrap();
    let offset = src.find("f(int").unwrap();
    let r = e
        .request(
            "signature/describe",
            json!({"file": file, "offset": offset, "configs": ["x64-debug"], "files": [file]}),
        )
        .await
        .unwrap();
    let got: Vec<Value> = r["parameters"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["constPointer"].clone())
        .collect();
    assert_eq!(
        got,
        vec![
            json!("const int *"),
            Value::Null, // written through
            json!("const char *"),
            Value::Null, // const already
            Value::Null, // two levels
            Value::Null, // through a typedef
            Value::Null, // escapes to a non-const pointer
        ],
        "{r}"
    );
    e.shutdown().await;
}
