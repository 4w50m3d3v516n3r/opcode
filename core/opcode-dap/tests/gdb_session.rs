//! M4 core acceptance against real GDB (DAP mode) and the mixed C++/NASM/GAS
//! template built in Debug (with NASM DWARF, ADR-010).
//!
//! Ignored by default (needs MSYS2 UCRT64 with GCC, NASM, CMake, Ninja, GDB):
//!   cargo test -p opcode-dap --test gdb_session -- --ignored --nocapture

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use opcode_dap::{Options, Session};
use serde_json::{Value, json};
use tokio::sync::mpsc;

const BIN: &str = r"C:\msys64\ucrt64\bin";

fn repo() -> PathBuf {
    let p = std::fs::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")).unwrap();
    PathBuf::from(p.display().to_string().trim_start_matches(r"\\?\"))
}

fn run(cmd: &mut Command) {
    let out = cmd.output().expect("spawn");
    assert!(
        out.status.success(),
        "{cmd:?}\n{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Create and build the mixed template (Debug, NASM DWARF) once.
fn build_mixed() -> PathBuf {
    let base = repo().join("target/dap-acceptance");
    let root = base.join("mixed");
    let exe = root.join("build/x64-debug/mixed.exe");
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    run(Command::new(cargo).args(["build", "-q", "-p", "opcode-nasm-dwarf"]));
    let _ = std::fs::remove_dir_all(&base);
    let plugin = repo().join("plugins/templates-asm");
    let manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(plugin.join("plugin.json")).unwrap())
            .unwrap();
    let defs: Vec<opcode_build::template::TemplateDef> =
        serde_json::from_value(manifest["contributes"]["templates"].clone()).unwrap();
    let def = defs.into_iter().find(|t| t.id == "mixed-cpp-asm").unwrap();
    let def = opcode_build::template::TemplateDef {
        plugin_dir: plugin,
        ..def
    };
    opcode_build::template::create(&def, &root, "mixed", &Default::default()).unwrap();
    let converter =
        std::fs::canonicalize(repo().join("target/debug/opcode-nasm-dwarf.exe")).unwrap();
    let converter = converter
        .display()
        .to_string()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/");
    let tc = base.join("toolchain.cmake");
    std::fs::write(
        &tc,
        format!(
            "set(CMAKE_C_COMPILER \"C:/msys64/ucrt64/bin/gcc.exe\" CACHE FILEPATH \"\" FORCE)\n\
             set(CMAKE_CXX_COMPILER \"C:/msys64/ucrt64/bin/g++.exe\" CACHE FILEPATH \"\" FORCE)\n\
             set(CMAKE_ASM_COMPILER \"C:/msys64/ucrt64/bin/gcc.exe\" CACHE FILEPATH \"\" FORCE)\n\
             set(CMAKE_ASM_NASM_COMPILER \"C:/msys64/ucrt64/bin/nasm.exe\" CACHE FILEPATH \"\" FORCE)\n\
             set(CMAKE_MAKE_PROGRAM \"C:/msys64/ucrt64/bin/ninja.exe\" CACHE FILEPATH \"\" FORCE)\n\
             set(CMAKE_ASM_NASM_COMPILE_OBJECT \"<CMAKE_ASM_NASM_COMPILER> <DEFINES> <INCLUDES> <FLAGS> -f win64 -g -F cv8 -o <OBJECT> <SOURCE>\" \"\\\"{converter}\\\" <OBJECT>\")\n"
        ),
    )
    .unwrap();
    let path = format!("{BIN};{}", std::env::var("PATH").unwrap_or_default());
    run(Command::new(format!(r"{BIN}\cmake.exe"))
        .args([
            "--preset",
            "x64-debug",
            &format!("-DCMAKE_TOOLCHAIN_FILE={}", tc.display()),
        ])
        .current_dir(&root)
        .env("PATH", &path));
    run(Command::new(format!(r"{BIN}\cmake.exe"))
        .args(["--build", "build/x64-debug"])
        .current_dir(&root)
        .env("PATH", &path));
    assert!(exe.is_file());
    root
}

struct Dbg {
    s: std::sync::Arc<Session>,
    events: mpsc::UnboundedReceiver<Value>,
    thread: i64,
}

impl Dbg {
    async fn wait(&mut self, event: &str) -> Value {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        loop {
            let e = tokio::time::timeout_at(deadline, self.events.recv())
                .await
                .unwrap_or_else(|_| panic!("timed out waiting for {event}"))
                .expect("event channel closed");
            if e["event"] == "output" {
                print!("  | {}", e["body"]["output"].as_str().unwrap_or(""));
            }
            if e["event"] == event {
                if event == "stopped" {
                    self.thread = e["body"]["threadId"].as_i64().unwrap_or(1);
                    self.s.on_stopped().await;
                }
                return e;
            }
            assert!(
                e["event"] != "terminated" || event == "terminated",
                "terminated early while waiting for {event}"
            );
        }
    }

    async fn req(&self, cmd: &str, args: Value) -> Value {
        self.s
            .request(cmd, args)
            .await
            .unwrap_or_else(|e| panic!("{e}"))
    }

    async fn custom(&self, cmd: &str, args: Value) -> Value {
        self.s
            .custom(cmd, &args)
            .await
            .unwrap_or_else(|e| panic!("{e}"))
    }

    async fn top(&self) -> (String, String, i64) {
        let st = self
            .req(
                "stackTrace",
                json!({ "threadId": self.thread, "levels": 20 }),
            )
            .await;
        let f = &st["stackFrames"][0];
        (
            f["name"].as_str().unwrap_or("").to_string(),
            f["source"]["path"].as_str().unwrap_or("").to_string(),
            f["line"].as_i64().unwrap_or(0),
        )
    }

    async fn frames(&self) -> Vec<(String, String)> {
        let st = self
            .req(
                "stackTrace",
                json!({ "threadId": self.thread, "levels": 20 }),
            )
            .await;
        st["stackFrames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                (
                    f["name"].as_str().unwrap_or("").to_string(),
                    f["source"]["name"].as_str().unwrap_or("").to_string(),
                )
            })
            .collect()
    }

    async fn step(&mut self, cmd: &str, granularity: &str) {
        self.req(
            cmd,
            json!({ "threadId": self.thread, "granularity": granularity }),
        )
        .await;
        self.wait("stopped").await;
    }
}

async fn start(root: &Path, program: &str, bps: &[(&str, i64)], filters: &[&str]) -> Dbg {
    let (tx, rx) = mpsc::unbounded_channel();
    let vars = vec![(
        "PATH".to_string(),
        Some(format!(r"{BIN};C:\Windows\System32;C:\Windows")),
    )];
    let opts = Options {
        gdb: PathBuf::from(format!(r"{BIN}\gdb.exe")),
        vars,
        cwd: root.to_path_buf(),
        work: root.join("build/.opcode-dap"),
    };
    let s = Session::start(&opts, tx).await.unwrap();
    let init = s
        .request("initialize", json!({ "clientID": "opcode", "adapterID": "gdb", "linesStartAt1": true, "columnsStartAt1": true, "pathFormat": "path" }))
        .await
        .unwrap();
    assert_eq!(init["supportsSteppingGranularity"], true);
    let exe = root.join("build/x64-debug").join(program);
    let launch = s
        .send(
            "launch",
            json!({ "program": exe, "cwd": root, "stopAtBeginningOfMainSubprogram": false }),
        )
        .await
        .unwrap();
    for (file, line) in bps {
        let r = s
            .request(
                "setBreakpoints",
                json!({ "source": { "path": root.join(file) }, "breakpoints": [{ "line": line }] }),
            )
            .await
            .unwrap();
        println!("breakpoint {file}:{line} → {}", r["breakpoints"][0]);
    }
    s.request("setExceptionBreakpoints", json!({ "filters": filters }))
        .await
        .unwrap();
    s.request("configurationDone", json!({})).await.unwrap();
    let resp = tokio::time::timeout(Duration::from_secs(30), launch)
        .await
        .unwrap()
        .unwrap();
    opcode_dap::response_body("launch", resp).unwrap();
    Dbg {
        s,
        events: rx,
        thread: 1,
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn mixed_cpp_nasm_gas_debugging() {
    let root = build_mixed();
    let norm = |p: &str| p.replace('/', "\\").to_lowercase();
    let src = |f: &str| norm(&root.join("src").join(f).display().to_string());

    // Breakpoint in C++ on the line that calls into NASM.
    let mut d = start(&root, "mixed.exe", &[("src/main.cpp", 18)], &[]).await;
    d.wait("stopped").await;
    let (_, path, line) = d.top().await;
    assert_eq!((norm(&path), line), (src("main.cpp"), 18));

    // Step by source line from C++ into the NASM function. "Just My Code"
    // skips the toolchain's headers and runtime (std::vector accessors).
    d.custom("opcode/justMyCode", json!({ "skip": [r"C:\msys64"] }))
        .await;
    let mut reached = false;
    for _ in 0..5 {
        d.step("stepIn", "line").await;
        let (name, path, line) = d.top().await;
        println!("  at {name} {path}:{line}");
        if norm(&path) == src("sum.asm") {
            reached = true;
            break;
        }
    }
    assert!(reached, "did not step into sum.asm");
    let frames = d.frames().await;
    println!("call stack in NASM: {frames:?}");
    assert!(
        frames[0].1 == "sum.asm" && frames.iter().any(|f| f.0 == "main" && f.1 == "main.cpp"),
        "{frames:?}"
    );

    // Instruction stepping: registers change (rip, rsp after a push).
    d.custom("opcode/registers", json!({})).await;
    d.step("next", "instruction").await;
    d.step("next", "instruction").await;
    let regs = d.custom("opcode/registers", json!({})).await;
    let changed: Vec<String> = serde_json::from_value(regs["changed"].clone()).unwrap_or_default();
    println!("changed after an instruction step: {changed:?}");
    assert!(changed.contains(&"rip".to_string()), "{changed:?}");
    let rax = regs["groups"][0]["registers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "rax")
        .cloned();
    assert!(rax.is_some(), "general registers present");
    let xmm0 = regs["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["registers"].as_array().unwrap().iter())
        .find(|r| r["name"] == "xmm0")
        .cloned()
        .expect("xmm0");
    assert!(
        xmm0["lanes"]["v4_float"]
            .as_array()
            .is_some_and(|l| l.len() == 4),
        "{xmm0}"
    );
    let eflags = regs["groups"][0]["registers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "eflags")
        .cloned()
        .unwrap();
    assert!(eflags["flags"]["ZF"].is_number(), "{eflags}");
    let history = d.custom("opcode/registerHistory", json!({})).await;
    assert!(history["entries"].as_array().unwrap().len() >= 2);

    // Edit a register.
    d.custom(
        "opcode/setRegister",
        json!({ "name": "rax", "value": "0x1234" }),
    )
    .await;
    let regs = d.custom("opcode/registers", json!({})).await;
    let rax = regs["groups"][0]["registers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "rax")
        .cloned()
        .unwrap();
    assert_eq!(rax["value"], "0x0000000000001234");

    // Raw stack: return address into main, unwind info present (.pdata).
    let stack = d.custom("opcode/stack", json!({ "count": 32 })).await;
    let notes: Vec<String> = stack["slots"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| {
            s["notes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_str().unwrap().to_string())
        })
        .collect();
    println!("stack notes: {notes:?}");
    assert!(
        notes
            .iter()
            .any(|n| n.starts_with("return address of map_sum_nasm") && n.ends_with("main")),
        "{notes:?}"
    );
    assert!(
        notes.iter().any(|n| n.starts_with("saved rbx")),
        "{notes:?}"
    );
    assert!(
        notes
            .iter()
            .any(|n| n.starts_with("shadow space for map_sum_nasm")),
        "{notes:?}"
    );
    assert_eq!(
        stack["frames"][0]["unwindInfo"], true,
        "map_sum_nasm has hand-written .pdata"
    );

    // Memory: read the stack, write a slot, read it back.
    let rsp = stack["slots"][0]["address"].as_str().unwrap().to_string();
    let region = d.custom("opcode/region", json!({ "address": rsp })).await;
    assert_eq!(region["kind"], "stack", "{region}");
    let before = d
        .req(
            "readMemory",
            json!({ "memoryReference": rsp, "offset": 64, "count": 8 }),
        )
        .await;
    d.req(
        "writeMemory",
        json!({ "memoryReference": rsp, "offset": 64, "data": "AQIDBAUGBwg=" }),
    )
    .await;
    let after = d
        .req(
            "readMemory",
            json!({ "memoryReference": rsp, "offset": 64, "count": 8 }),
        )
        .await;
    assert_eq!(
        after["data"], "AQIDBAUGBwg=",
        "memory edit: {before} → {after}"
    );
    d.req(
        "writeMemory",
        json!({ "memoryReference": rsp, "offset": 64, "data": before["data"] }),
    )
    .await;

    // Disassembly in Intel syntax.
    d.custom("opcode/setDisassemblyFlavor", json!({ "flavor": "intel" }))
        .await;
    let st = d
        .req("stackTrace", json!({ "threadId": d.thread, "levels": 1 }))
        .await;
    let ip = st["stackFrames"][0]["instructionPointerReference"]
        .as_str()
        .unwrap()
        .to_string();
    // From the function's start: the code before the PC is visible too.
    let func_start = d
        .custom("opcode/disassemblyStart", json!({ "address": ip }))
        .await;
    let from = func_start["address"].as_str().unwrap().to_string();
    assert_ne!(from, ip, "the PC is past the function's first instruction");
    let whole = d
        .req(
            "disassemble",
            json!({ "memoryReference": from, "instructionCount": 20, "resolveSymbols": true }),
        )
        .await;
    let addrs: Vec<&str> = whole["instructions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["address"].as_str().unwrap())
        .collect();
    assert!(addrs.contains(&ip.as_str()), "{ip} in {addrs:?}");
    let dis = d
        .req(
            "disassemble",
            json!({ "memoryReference": ip, "instructionCount": 6, "resolveSymbols": true }),
        )
        .await;
    let text: Vec<&str> = dis["instructions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["instruction"].as_str().unwrap())
        .collect();
    println!("disassembly: {text:?}");
    assert!(
        text.iter().all(|t| !t.contains('%')),
        "Intel syntax: {text:?}"
    );

    // Back to C++, then into GAS via a breakpoint in dot.S.
    d.step("stepOut", "line").await;
    let (_, path, _) = d.top().await;
    assert_eq!(norm(&path), src("main.cpp"));
    let bp = d
        .req("setBreakpoints", json!({ "source": { "path": root.join("src/dot.S") }, "breakpoints": [{ "line": 13 }] }))
        .await;
    assert_eq!(bp["breakpoints"][0]["verified"], true, "{bp}");
    d.req("continue", json!({ "threadId": d.thread })).await;
    d.wait("stopped").await;
    let frames = d.frames().await;
    println!("call stack in GAS: {frames:?}");
    assert_eq!(frames[0], ("dot_i32_gas".to_string(), "dot.S".to_string()));
    assert!(frames.iter().any(|f| f.0 == "main"));
    // Modules with symbol status (Q32): our program has debug info, system
    // DLLs only exports.
    let mods = d.custom("opcode/modules", json!({})).await;
    let list = mods["modules"].as_array().unwrap();
    assert_eq!(list[0]["symbols"], "debug", "{}", list[0]);
    assert!(
        list.iter().any(|m| m["path"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .ends_with("kernel32.dll")
            && m["symbols"] == "exports"),
        "{mods}"
    );
    let fi = d.custom("opcode/frames", json!({})).await;
    assert_eq!(
        fi["frames"][0]["unwindInfo"], true,
        "GAS .seh_* directives produce .pdata"
    );
    d.step("stepOut", "line").await;
    let (_, path, _) = d.top().await;
    assert_eq!(norm(&path), src("main.cpp"));

    // Set next statement / run to line.
    let addr = d
        .custom(
            "opcode/lineAddress",
            json!({ "path": root.join("src/main.cpp"), "line": 21 }),
        )
        .await;
    assert!(addr["address"].as_str().unwrap().starts_with("0x"));
    d.s.shutdown().await;

    // C++ exception thrown through the NASM frame: the throw filter stops,
    // and the call stack shows the NASM function between C++ frames.
    let mut t = start(&root, "mixed_tests.exe", &[], &["throw"]).await;
    let stop = t.wait("stopped").await;
    // GDB reports the C++ catchpoint as reason "breakpoint" (or "exception").
    assert!(
        matches!(
            stop["body"]["reason"].as_str(),
            Some("exception" | "breakpoint")
        ),
        "{stop}"
    );
    let frames = t.frames().await;
    println!("call stack at throw: {frames:?}");
    let pos = |n: &str| frames.iter().position(|f| f.0.contains(n));
    let (a, b, c) = (pos("throw_on_seven"), pos("map_sum_nasm"), pos("main"));
    assert!(
        a.is_some() && b.is_some() && c.is_some() && a < b && b < c,
        "{frames:?}"
    );
    t.s.shutdown().await;
}
