# {{name}}

Static library with tests (C++20): a small statistics library and its unit tests (GoogleTest or Catch2 from MSYS2).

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

Run the tests with **Run** (profile "Unit tests") or `ctest --test-dir build/x64-debug`.
