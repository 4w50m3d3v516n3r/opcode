# ADR-016: LLVM version pin and shipping `opcode-refactord`

Status: Accepted (R0)

## Context

The sidecar links Clang LibTooling (ADR-015). LibTooling's C++ API changes
between LLVM major versions, and MSYS2 updates LLVM in place: a sidecar built
against LLVM 22 does not load `libLLVM-23.dll`. The spec asks to pin the
version in one place, ship the runtime DLLs with the IDE, and record what
that adds to the installer.

Measured on this machine (MSYS2 UCRT64, clang/llvm 22.1.4-4, GCC 16.1):
MSYS2's LLVM is built with GCC (`libLLVM-22.dll` and `libclang-cpp.dll`
import `libstdc++-6.dll`), so the UCRT64 GCC can build the sidecar.

| File                                                                                                                                           | Size     | xz -6   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- |
| `libLLVM-22.dll`                                                                                                                               | 147.0 MB | 27.5 MB |
| `libclang-cpp.dll`                                                                                                                             | 59.4 MB  | 12.5 MB |
| `libstdc++-6.dll`, `libgcc_s_seh-1.dll`, `libwinpthread-1.dll`, `libffi-8.dll`, `libxml2-16.dll`, `libiconv-2.dll`, `zlib1.dll`, `libzstd.dll` | ~6 MB    | ~2 MB   |
| Opcode 0.2.2 installer today                                                                                                                   |          | 6.3 MB  |

## Decision

1. **The pin lives in one file, `core/opcode-refactord/llvm-version.txt`**
   (`22`). The sidecar's CMake reads it and requires
   `find_package(Clang <major> REQUIRED CONFIG)` with an exact major match; the
   Rust core reads it at compile time (`include_str!`) and rejects a sidecar
   whose `initialize` reports another major version. Raising the pin is a
   one-line change plus whatever API updates the compiler asks for.
2. **The sidecar ships with its own DLLs** in `<install>\refactord\`, copied
   from the MSYS2 environment at build time (the list is computed from the
   import tables, not hard-coded). It does not use the user's MSYS2 at run
   time, so an MSYS2 update cannot break it; clangd keeps coming from the
   user's MSYS2.
3. **Size:** the installer grows from about 6 MB to about 48 MB, installed
   size by about 215 MB. It is worth it: the transformer cannot exist without
   Clang's semantic AST, and Clang's own DLLs are the supported way to get it
   on MinGW. A static link of only the needed Clang/LLVM components may be
   smaller; it is measured once the sidecar has its R1 operations and adopted
   if it saves at least a third.
4. **Building it is part of the release build.** `npm run build:refactord`
   (CMake + Ninja in the UCRT64 environment) runs before `tauri build`; the
   app looks for the sidecar next to its executable (installed) or in
   `target/refactord` (development). Without the MSYS2 `llvm` package the
   script stops with the `pacman` command to run.

## Consequences

- Installer and installed size grow substantially (numbers above).
- An LLVM upgrade is a deliberate change of one file, tested by CI, never a
  side effect of `pacman -Syu`.
  </content>
  </invoke>
