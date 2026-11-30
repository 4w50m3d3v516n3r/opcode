# {{name}}

Direct3D 11 starter (C++): a window, a Direct3D 11 device and flip-model swap chain, HLSL compiled at runtime, and a triangle.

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

Without a GPU (for example in a VM) the program falls back to the WARP software rasteriser.
