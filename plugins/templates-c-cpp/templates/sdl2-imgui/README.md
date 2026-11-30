# {{name}}

SDL2 + Dear ImGui tool app (C++): a resizable window with an immediate-mode UI.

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

SDL2 comes from MSYS2; Dear ImGui (MIT) is downloaded by CMake on the first configure, pinned to v1.91.9b and its SHA-256.
