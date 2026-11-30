# {{name}}

GAS x64 Win32 GUI app: a message box, then a window with a message loop, in GNU assembler (Intel syntax) with the C preprocessor providing Win32 constants.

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

Assembly source-level debugging arrives with M4 (see ADR-010 for NASM).
