# {{name}}

Modern C++ command-line tool: argument parsing with CLI11, formatting with fmt and logging with spdlog (all from MSYS2).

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
