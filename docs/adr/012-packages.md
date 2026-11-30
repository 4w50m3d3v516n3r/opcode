# ADR-012: Packages — MSYS2 first, vcpkg on demand, an asm registry with pinned hashes

Status: Accepted (M5)

## Context

Spec §8: one searchable package UI over MSYS2 pacman (primary) and vcpkg
(secondary, manifest mode, MinGW triplets, installed on demand). It shows
name, description, version, license, dependencies, source and install size.
One click installs a package and updates `CMakeLists.txt`
(`find_package` + `target_link_libraries`), with a diff shown before
writing. Dependencies are recorded in `opcode.project.json` (and
`vcpkg.json`) and restored with one command. New projects offer opt-in
"essentials". An Include Paths & Libraries view shows each target's folders
and libraries with their origin; a manual add writes CMake. For assembly: a
git-hosted JSON registry seeded in `/registry`, every entry verified to
assemble and link with GCC/ld; "Search GitHub" with license and stars and
unvetted results marked; a first-party `opcode-gas-win64`; a per-user store;
projects record their packages in `asmPackages`, wired into CMake include
paths automatically.

## Decision

1. **New crate `opcode-pkg`** (no Tauri): pacman output parsing
   (`-Ss`, `-Si`, `-Ql`), CMake usage from a package's installed files
   (`lib/cmake/*/…Config.cmake` → `find_package(<Name> CONFIG)` and its
   imported targets; pkg-config → `pkg_check_modules(… IMPORTED_TARGET)`;
   otherwise header-only), the vcpkg port index (`ports/*/vcpkg.json`) and
   `usage` files, `vcpkg.json` edits, the CMakeLists editor with a unified
   diff, and the asm registry (index, install, GitHub). The app
   (`core/opcode-app/src/packages.rs`) runs pacman and the installers.
2. **Plans, then apply.** Adding packages produces a plan: the new text of
   each file (`CMakeLists.txt`, `vcpkg.json`, `cmake/OpcodeAsmPackages.cmake`),
   its diff, the dependencies to record, and the MSYS2 packages to install
   first. The UI installs those (the M2 installer, `pacman -S` in the
   validated environment), plans again (now the package's CMake files tell
   its targets) and shows the diff in **Review Changes**. Apply refuses to
   write when a file changed since the preview. Adding twice changes nothing.
3. **The CMake edit.** `find_package(X REQUIRED)` goes after the last
   `find_package`, else after `project()`; a block `# <name> (added by
   Opcode)` with `target_compile_definitions` and `target_link_libraries`
   goes after the target's definition (`add_executable`/`add_library`, the
   first target unless one is chosen). No CMake is generated elsewhere and
   nothing is hidden: the project still builds in any CMake tool.
4. **Essentials are a plugin contribution** (`contributes.packages`, plugin
   `packages-essentials`): id, title, MSYS2 package pattern (`{prefix}-boost`)
   and vcpkg port, license, tags for suggestions by project type, a "large"
   mark (protobuf, gRPC), and a CMake usage where the files do not tell
   (Boost → `Boost::headers`; standalone ASIO → `ASIO_STANDALONE`,
   `_WIN32_WINNT=0x0A00`, `ws2_32`, `mswsock`). MSYS2 is used when it has the
   package; Dear ImGui, magic_enum and cpp-httplib come from vcpkg.
5. **vcpkg** lives in `packages.vcpkgRoot` (default
   `%LOCALAPPDATA%\Opcode\vcpkg`), cloned and bootstrapped on request
   ("Install vcpkg", needs Git). A project uses it when it has a
   `vcpkg.json`: the configure passes vcpkg's toolchain file, chain-loads
   Opcode's (`VCPKG_CHAINLOAD_TOOLCHAIN_FILE`) and sets the triplet
   `x64-mingw-dynamic` / `x86-mingw-dynamic` (`packages.vcpkgLinkage` =
   `static` selects `*-mingw-static`) as target and host triplet. Ports are
   installed into the build folder during configure; a changed toolchain
   file (vcpkg added) configures fresh, a newer `vcpkg.json` reconfigures.
   No baseline is written: the ports tree of the vcpkg checkout decides the
   versions (add `builtin-baseline` to pin them).
6. **Dependencies** are recorded as `{name, source, package}` with the MSYS2
   package as a pattern (`{prefix}-fmt`), so the same project restores for
   x64 (UCRT64) and x86 (MINGW32). **Restore** installs missing MSYS2
   packages and assembly packages; vcpkg ports are restored by the configure.
7. **Assembly registry.** `registry/index.json` (bundled with Opcode; more
   index URLs or files in `packages.asmRegistries`) lists entries with name,
   description, assembler, syntax, architectures, license, homepage, source
   (individual files or one archive, each with a SHA-256), include folders,
   libraries, extra CMake lines (`{target}`), usage, and the toolchain it was
   verified with. Downloads use Windows' `curl.exe` (https only) and
   `tar.exe`; a hash mismatch installs nothing. Packages go to a per-user
   store, `%LOCALAPPDATA%\Opcode\asm-packages\<name>\<version>`.
8. **Wiring asm packages.** A project gets `cmake/OpcodeAsmPackages.cmake`
   (checked in) with `opcode_asm_package(<target> <name> <version> INCLUDE …
   LIBS …)`, which adds the store folders to the target and fails with
   "Packages → Restore" when one is missing. Inside Opcode the toolchain file
   sets `OPCODE_ASM_PACKAGES`; outside, the helper uses the environment
   variable of that name or the default store.
9. **Verification.** `cargo test -p opcode-pkg --test registry -- --ignored`
   installs every entry (downloads and hashes included), assembles and links
   its sample in `registry/tests/<name>/` with NASM or GCC and checks the
   program's output. An entry without a sample, license or `verified` record
   fails the test.
10. **Search GitHub** queries the repository search API (`language:Assembly`)
    anonymously with the user's search words only. Results show stars,
    license and last push and are marked unvetted; repositories without a
    license cannot be added. An added repository is pinned to its current
    commit; include folders are guessed (`include`, `inc`, `macros`, else the
    root).
11. **Include Paths & Libraries** reads the File API target replies
    (`compileGroups` includes and defines, link `commandFragments`) and
    labels each item: CMake (in the project), MSYS2, vcpkg
    (`vcpkg_installed`), asm package (the store), toolchain (`-l` system
    libraries, GCC's own folders) or manual.

## Seed registry

| Package             | Assembler | License      | Source                                                                                                                                        |
| ------------------- | --------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `opcode-gas-win64`  | GAS       | MIT          | first-party: `FUNC`/`PROLOGUE`/`EPILOGUE`/`ENDFUNC` with `.seh_*` directives (Intel and AT&T), Win32 constants without C suffixes             |
| `opcode-nasm-win64` | NASM      | MIT          | first-party: `FUNC`/`PUSH_NONVOL`/`ALLOC_STACK`/`EPILOGUE`/`ENDFUNC` emitting `.pdata`/`.xdata`, Win32 constants                              |
| `nasmx`             | NASM      | BSD-2-Clause | github.com/thlorenz/nasmx at `35f709b`, archive SHA-256 pinned; `-w-pp-macro-def-case-single` silences NASM 3's warnings about its old macros |

Other GitHub candidates were left out: none had a license.

## Consequences

- Nothing about a project depends on Opcode: dependencies are ordinary CMake
  (`find_package`, `vcpkg.json`, a checked-in helper file).
- MSYS2 packages are shared by every project in that MSYS2 installation; a
  project cannot pin an MSYS2 package version (pacman has one version).
  Projects that need pinned versions use vcpkg with a baseline.
- The first configure with vcpkg builds its tools and the ports (about half a
  minute for a small port); later configures reuse vcpkg's binary cache.
- A GitHub package is unvetted by definition: it may not assemble with
  Opcode's toolchain, and its license is whatever GitHub reports.
