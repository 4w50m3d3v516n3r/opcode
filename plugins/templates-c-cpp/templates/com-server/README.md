# {{name}}

COM in-process server (C++): a minimal COM DLL (class factory, per-user registration) and a client that uses it.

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

The client registers the server under `HKEY_CURRENT_USER\Software\Classes` for
the duration of the run and removes the key afterwards.
