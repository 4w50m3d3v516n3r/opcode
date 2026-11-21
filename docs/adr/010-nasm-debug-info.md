# ADR-010: NASM source-level debug info on Win64

Status: Proposed (found at M2; decision due at M4 kickoff)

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

## Options

1. **Generate the DWARF ourselves (recommended).** Build NASM objects with
   `-f win64 -l <listing>`; inject one global marker label per section via
   NASM's pre-include (`-p`), so every section has a linkable start symbol;
   from the listing (source line → section offset) generate a companion
   object holding `.debug_info` (one compile unit per `.asm` file) and
   `.debug_line`, with relocations against the marker labels; link both.
   GDB then has full line tables for the real NASM output. Cost: a small DWARF
   line-program emitter in the build service, plus tests against GDB.
2. **YASM for debug builds** (`yasm -f win64 -g dwarf2`, MSYS2 package
   `mingw-w64-ucrt-x86_64-yasm`). Works with GDB, but YASM's last release is
   1.3.0 (2014), and its NASM compatibility is incomplete for newer
   instructions and preprocessor features: the debug build would assemble
   different code than release.
3. **Instruction-level only for NASM.** Disassembly view, instruction stepping,
   breakpoints on addresses/labels, no source lines. Honest but below the spec.

## Proposal

Option 1, implemented in M4 (debugging) with option 3 as the fallback if the
emitter slips. Until then, NASM debugging is instruction-level. The M2 NASM
probe validates assemble → link → run with `-f win64`.
