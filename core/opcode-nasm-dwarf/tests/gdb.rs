//! End-to-end: NASM (-g -F cv8) → opcode-nasm-dwarf → GCC link → GDB steps
//! through NASM source lines, into an %include'd macro and back, with a
//! correct backtrace. x64 (UCRT64) and x86 (MINGW32).
//!
//! Ignored by default (needs MSYS2 with NASM, GCC and GDB):
//!   cargo test -p opcode-nasm-dwarf --test gdb -- --ignored --nocapture

use std::path::{Path, PathBuf};
use std::process::Command;

const MSYS2: &str = r"C:\msys64";

const MACRO: &str = "%macro twice 1\n    add eax, %1\n    add eax, %1\n%endmacro\n";

fn program(x86: bool) -> String {
    let (main, puts, helper) = if x86 {
        ("_main", "_puts", "_helper")
    } else {
        ("main", "puts", "helper")
    };
    let call_puts = if x86 {
        "    push msg\n    call _puts\n    add esp, 4\n"
    } else {
        "    sub rsp, 40\n    lea rcx, [msg]\n    call puts\n    add rsp, 40\n"
    };
    format!(
        "{rel}%include \"inc.mac\"\nextern {puts}\nglobal {main}\nsection .rdata\nmsg: db \"dbg ok\", 0\nsection .text\n{helper}:\n    xor eax, eax\n    twice 3\n.done:\n    ret\n{main}:\n    call {helper}\n{call_puts}    xor eax, eax\n    ret\n",
        rel = if x86 {
            "; x86: absolute addressing\n"
        } else {
            "default rel\n"
        },
    )
}

fn run(dir: &Path, bin: &Path, exe: &str, args: &[&str]) -> String {
    let path = format!(
        "{};{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let program = if bin.join(exe).is_file() {
        bin.join(exe)
    } else {
        dir.join(exe)
    };
    let out = Command::new(program)
        .args(args)
        .current_dir(dir)
        .env("PATH", path)
        .output()
        .unwrap_or_else(|e| panic!("{exe}: {e}"));
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        out.status.success() || exe == "gdb.exe",
        "{exe} {args:?} failed:\n{text}"
    );
    text
}

fn check(subsystem: &str, format: &str) {
    let bin = PathBuf::from(MSYS2).join(subsystem).join("bin");
    if !bin.join("nasm.exe").is_file() || !bin.join("gdb.exe").is_file() {
        eprintln!("skipping {subsystem}: NASM or GDB missing");
        return;
    }
    let x86 = format == "win32";
    let dir = std::env::temp_dir().join(format!(
        "opcode-nasm-dwarf-{subsystem}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("inc.mac"), MACRO).unwrap();
    std::fs::write(dir.join("t.asm"), program(x86)).unwrap();
    run(
        &dir,
        &bin,
        "nasm.exe",
        &["-f", format, "-g", "-F", "cv8", "t.asm", "-o", "t.obj"],
    );
    let outcome = opcode_nasm_dwarf::convert_file(&dir.join("t.obj"), None).unwrap();
    assert!(
        matches!(
            outcome,
            opcode_nasm_dwarf::Outcome::Converted { files: 2, .. }
        ),
        "{outcome:?}"
    );
    // Converting twice is a no-op.
    assert_eq!(
        opcode_nasm_dwarf::convert_file(&dir.join("t.obj"), None).unwrap(),
        opcode_nasm_dwarf::Outcome::AlreadyConverted
    );
    run(&dir, &bin, "gcc.exe", &["t.obj", "-o", "t.exe"]);
    assert!(run(&dir, &bin, "t.exe", &[]).contains("dbg ok"));
    let gdb = run(
        &dir,
        &bin,
        "gdb.exe",
        &[
            "--batch",
            "-nx",
            "-ex",
            "break t.asm:14",
            "-ex",
            "run",
            "-ex",
            "step",
            "-ex",
            "step",
            "-ex",
            "bt",
            "-ex",
            "step",
            "-ex",
            "step",
            "-ex",
            "info line *$pc",
            "-ex",
            "bt",
            "-ex",
            "kill",
            "t.exe",
        ],
    );
    println!("--- {subsystem} ---\n{gdb}");
    let t_asm = dir.join("t.asm").display().to_string();
    let inc = dir.join("inc.mac").display().to_string();
    assert!(
        gdb.contains(&format!("file {t_asm}, line 14.")),
        "breakpoint on a NASM line:\n{gdb}"
    );
    assert!(
        gdb.contains(&format!("at {t_asm}:9")),
        "stepped into helper:\n{gdb}"
    );
    assert!(
        gdb.contains(&format!("at {inc}:2")),
        "stepped into the macro body:\n{gdb}"
    );
    assert!(
        gdb.contains(&format!("main () at {t_asm}:14")),
        "backtrace through the NASM caller:\n{gdb}"
    );
    assert!(
        gdb.contains(&format!("Line 12 of \"{t_asm}\"")),
        "back in t.asm after the macro:\n{gdb}"
    );
    assert!(
        gdb.contains(&format!("#0  helper () at {t_asm}:12")),
        "a local label (.done) stays inside its function:\n{gdb}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore]
fn gdb_steps_through_nasm_source_x64() {
    check("ucrt64", "win64");
}

#[test]
#[ignore]
fn gdb_steps_through_nasm_source_x86() {
    check("mingw32", "win32");
}
