# ADR-002: Debugging via GDB's native DAP mode + a gap-filling layer

Status: Accepted (design at M0, implementation at M4)

## Context

We need source-level debugging for C, C++, NASM and GAS and deep
instruction-level debugging (registers incl. SIMD lanes, memory, raw stack,
disassembly). All produce DWARF when built with GCC/`as`/NASM (`-F dwarf`), so
one debugger, GDB, covers every case. GDB ≥ 14 speaks DAP natively
(`gdb -i dap`). The local machine has GDB 17.2 from MSYS2 UCRT64.

Known gaps in GDB's DAP implementation (to re-verify against the GDB version
we pin in M2):

- No register _view_ request: registers are exposed as a "Registers" scope
  only, without vector-lane interpretations, and writes go through
  `setVariable`/`setExpression` with uneven support.
- `disassemble` has no syntax control (Intel vs AT&T is a GDB setting).
- No direct access to `info proc mappings`, `catch throw`/`catch catch`,
  `set var $rip`, thread freeze/thaw (`scheduler-locking`), or minidumps.
- `stepGranularity: "instruction"` is supported; `goto`/set-next-statement is
  not.

## Decision

1. `opcode-dap-host` spawns `gdb -i dap` per debug session and **proxies** DAP
   between the UI and GDB. It is a man-in-the-middle, not a reimplementation.
2. Gaps are filled in the proxy with **custom DAP requests** prefixed
   `opcode/` (e.g. `opcode/registers`, `opcode/setRip`,
   `opcode/memoryRegions`, `opcode/setDisassemblyFlavor`), implemented by
   sending standard `evaluate` requests with `context: "repl"` carrying GDB CLI
   commands (`info registers`, `p $xmm0`, `set disassembly-flavor intel`,
   `info proc mappings`, `set scheduler-locking on`, `catch throw`) and parsing
   the output. For structured data, prefer GDB Python via `evaluate`
   (`python print(json.dumps(...))`): GDB's DAP mode is itself written in
   Python, so this is always available and gives us JSON instead of scraping
   text.
3. We do **not** run a second GDB/MI connection in parallel: two front ends on
   one inferior race each other. If a gap cannot be filled through `evaluate`,
   the fallback is a whole-session GDB/MI adapter, decided then in a new ADR.
4. The register-snapshot ring buffer ("what changed" history) lives in the
   proxy: after every `stopped` event it fetches registers once and diffs.
   The UI labels it "step history (not reverse debugging)".

## Consequences

- One debugger to support and test. Mixed C++/ASM call stacks depend on correct
  CFI/SEH unwind info in assembly. The stack view warns when it is missing
  (spec §9).
- Text scraping is limited to commands without a Python API. Each scraper gets a
  unit test fed with captured output from the pinned GDB version.
- Windows SEH exception breakpoints are limited to what GDB exposes
  (`handle`/`catch signal`); this is called out in the UI.
