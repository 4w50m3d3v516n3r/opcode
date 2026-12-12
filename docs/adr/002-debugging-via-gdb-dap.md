# ADR-002: Debugging via GDB's native DAP mode + a gap-filling layer

Status: Accepted (design at M0, implemented at M4)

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

## Implementation (M4)

- `core/opcode-dap` (the `opcode-dap-host` of the design above): `Session` runs `gdb -i dap -q -nx` with the validated
  toolchain's environment, correlates requests and responses, and forwards
  events. `opcode/*` requests use `evaluate` (context `repl`): GDB CLI, and a
  Python helper module (`opcode_gdb.py`, imported once per session) that
  returns JSON: `registers` (groups, RFLAGS bits, vector lanes), `stack` (raw
  slots annotated from `info frame`: return addresses, saved registers,
  Win64 shadow space), `frame_info` (unwind coverage from the PE's
  `.pdata`), `region`, `line_address`, `disassembly_start`. Plus
  `setRegister`, `setPc`, `runTo` (temporary breakpoint + continue), `watch`
  (data breakpoints), `schedulerLocking`, `justMyCode` (`skip -gfi` for the
  toolchain and MinGW runtime sources), `setDisassemblyFlavor`.
- Register snapshots are taken after every `stopped` event before the UI
  sees it; `opcode/registers` reports what changed, `opcode/registerHistory`
  keeps 64 steps ("step history, not reverse debugging").
- `core/opcode-app/src/debug.rs`: one session at a time, started from the
  run profile (or attached to a PID), breakpoints/exception filters replayed
  before `configurationDone`.

GDB 17/18 DAP facts found on Windows (each covered by a test):

- `launch` is answered only after `configurationDone`.
- `launch`'s `env` replaces the program's whole environment (an empty map
  removes `PATH`, so the MinGW DLLs are not found); variables are put into
  GDB's environment instead, which the program inherits.
- `disassemble` ignores negative `instructionOffset`s (it skips forward);
  context before the PC comes from disassembling from the function's start.
- C++ exception filters (`throw`, `catch`) are supported; the stop is
  reported with reason `breakpoint`.
- The program's console output arrives as `output` events, but GDB reads it by
  whole lines, as text in the ANSI code page: output without a newline never
  arrives, and a byte outside the code page ends the output for good. Opcode's
  GDB helper therefore gives the program its own pipe and sends the events
  itself (`_take_output` in `opcode_gdb.py`), and makes the C runtime's stdout
  and stderr unbuffered. `debug.externalConsole` gives it its own console.
- `__ImageBase` is not resolvable; the image base is found from `info
  files` (the `MZ` page at or below `.text`).
- No data-breakpoint requests: filled with `watch`/`rwatch`/`awatch`.
