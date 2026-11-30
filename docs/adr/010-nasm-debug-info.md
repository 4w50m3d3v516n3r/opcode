# ADR-010: NASM source-level debug info on Win64

Status: Accepted (decided before M4: option 1, generate the DWARF ourselves;
implemented in `core/opcode-nasm-dwarf`)

## Context

The spec's debug-info matrix lists `nasm -f win64 -g -F dwarf` for full
source-line stepping of NASM code in GDB. Verified at M2 with NASM 3.01:

- `nasm -f win64 -y` lists only `cv8` (CodeView) for win64/win32;
  `-F dwarf` fails with "unrecognized debug format `dwarf' for output format
  `win64'". GDB cannot read CodeView.
- Workaround tried: `nasm -f elf64 -g -F dwarf` → `objcopy -O pe-x86-64`
  → link. The conversion turns RIP-relative `R_X86_64_PC32` relocations into
  `IMAGE_REL_AMD64_ADDR32` and corrupts symbol indexes; `ld` fails ("relocation
  truncated to fit", "illegal symbol index"). Not viable.

So the requirement cannot be met as written.

## Options considered

1. **Generate the DWARF ourselves.** (chosen)
2. **YASM for debug builds** (`yasm -f win64 -g dwarf2`). Works with GDB, but
   YASM's last release is 1.3.0 (2014) and its NASM compatibility is
   incomplete: the debug build would assemble different code than release.
3. **Instruction-level only for NASM.** Below the spec.

## Decision

Option 1, refined during implementation: the line information comes from
NASM itself rather than from a listing file.

- NASM assembles with `-g -F cv8`. Its CodeView output (`.debug$S`) already
  holds exact (section offset → file, line) rows, with `%include` files and
  macro expansions attributed to the right file and line, plus full paths.
  (A listing names no files and is ambiguous with includes and macros.)
- `opcode-nasm-dwarf` reads those rows and writes DWARF 4 into the same COFF
  object: `.debug_abbrev`, `.debug_info` (one compile unit; one
  `DW_TAG_subprogram` per code label, spanning to the next label; NASM's
  `parent.local` labels stay inside their function), `.debug_line` (one
  sequence per code section, absolute file names) and `.debug_ranges` for
  several code sections. Addresses use `ADDR64`/`DIR32` relocations against
  the object's own symbols, section offsets use `SECREL`, exactly as GNU as
  does. The CodeView sections are marked `IMAGE_SCN_LNK_REMOVE`, so `ld`
  drops them. Running the converter twice is a no-op.
- The same code runs as `opcode.exe --nasm-dwarf <object>` (no extra program
  to ship) and as `opcode-nasm-dwarf.exe` (tests, CI).
- **CMake projects:** the generated toolchain file (ADR-011) sets
  `CMAKE_ASM_NASM_COMPILE_OBJECT` for Debug and RelWithDebInfo to assemble
  with `-g -F cv8` and then run the converter. Outside Opcode the project
  builds unchanged (without NASM debug info). **Quick projects** add the same
  step. Release builds are untouched.

## Verification

- GDB 17/18 with the converted objects, x64 (UCRT64) and x86 (MINGW32): a
  breakpoint on a NASM line, `step` into a NASM function, through an
  `%include`d macro and back, `bt` through NASM frames, a local label inside a
  function (`cargo test -p opcode-nasm-dwarf --test gdb -- --ignored`).
- Mixed C++/NASM/GAS template: break on the NASM function, step by line, `bt`
  shows the C++ caller, `finish` returns to C++; the C++ exception test
  through the NASM function with hand-written unwind data still passes.
- Every NASM template built in Debug carries the DWARF (template acceptance
  test); the IDE's quick NASM build does too (E2E).

## Consequences

- NASM source-level debugging is available on x64 and x86 with the M4
  debugger work building on GDB's normal DWARF support.
- Call stacks through NASM functions need unwind data (`.pdata`) like any
  Win64 code; the templates show how to write it by hand. GDB's prologue
  analysis handles simple frames without it.
- NASM includes resolve relative to the build folder, not the source file;
  NASM templates and quick builds add the source folder to the include path.
