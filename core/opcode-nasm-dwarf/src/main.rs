//! `opcode-nasm-dwarf <object> [-o <output>]`: add DWARF line tables to a
//! NASM win64/win32 object assembled with `-g -F cv8` (ADR-010).

use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let mut input = None;
    let mut output = None;
    while let Some(a) = args.next() {
        match a.as_str() {
            "-o" => output = args.next().map(PathBuf::from),
            "-h" | "--help" => {
                println!("usage: opcode-nasm-dwarf <object> [-o <output>]");
                return ExitCode::SUCCESS;
            }
            _ => input = Some(PathBuf::from(a)),
        }
    }
    let Some(input) = input else {
        eprintln!("usage: opcode-nasm-dwarf <object> [-o <output>]");
        return ExitCode::from(2);
    };
    match opcode_nasm_dwarf::convert_file(&input, output.as_deref()) {
        Ok(_) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{}: error: {e}", input.display());
            ExitCode::FAILURE
        }
    }
}
