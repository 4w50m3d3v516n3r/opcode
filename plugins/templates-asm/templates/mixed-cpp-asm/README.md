# {{name}}

Mixed C++ and assembly (NASM + GAS): a C++ host calling NASM and GAS functions that demonstrate the Win64 ABI: shadow space, stack alignment, non-volatile registers (rbx, rsi, rdi, r12, xmm6) and unwind data, with unit tests.

## Build and run

In Opcode: pick the configuration and architecture in the title bar, then
**Build** (Ctrl+Shift+B) and **Run** (Ctrl+F5).

Outside Opcode, from an MSYS2 shell of the matching environment (UCRT64 for
x64, MINGW32 for x86):

```sh
cmake --preset x64-debug
cmake --build build/x64-debug
```

The presets carry no machine-specific paths, so any CMake-aware tool works.

The NASM function `map_sum_nasm` carries hand-written `.pdata`/`.xdata` unwind data (NASM has no SEH directives); the unit tests throw a C++ exception through it.

Assembly source-level debugging arrives with M4 (see ADR-010 for NASM).
