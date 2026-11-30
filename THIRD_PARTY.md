# Third-party code and data

Automated checks: `npm run check:licenses` (npm packages, allowlist in
`scripts/check-licenses.mjs`) and `cargo deny check` (Rust crates, allowlist in
`deny.toml`). CI fails on any license outside these lists.

## Bundled into Opcode

| Component                                                                                     | License                                       | Use                                              |
| --------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------ |
| Tauri, wry, tao, tauri-plugin-dialog and their Rust dependencies                              | MIT / Apache-2.0                              | App shell, native folder/file dialogs            |
| serde, serde_json, semver, thiserror, tokio                                                   | MIT / Apache-2.0                              | Core                                             |
| jsonschema (Rust)                                                                             | MIT                                           | Settings and manifest validation                 |
| ignore, grep-searcher, grep-regex, grep-matcher (ripgrep crates)                              | MIT / Unlicense                               | Workspace search and file enumeration (ADR-006)  |
| encoding_rs                                                                                   | (Apache-2.0 OR MIT) AND BSD-3-Clause          | UTF-16 / Windows-1252 file encodings             |
| notify                                                                                        | CC0-1.0                                       | File watcher                                     |
| portable-pty                                                                                  | MIT                                           | ConPTY terminals                                 |
| trash                                                                                         | MIT                                           | Delete to the Recycle Bin                        |
| winreg                                                                                        | MIT                                           | Finding MSYS2 installs in the registry           |
| regex                                                                                         | MIT OR Apache-2.0                             | Tool version parsing, probe failure hints        |
| SolidJS, @tauri-apps/api, @tauri-apps/plugin-dialog                                           | MIT / Apache-2.0                              | UI                                               |
| Monaco Editor (`monaco-editor`), incl. its C/C++ Monarch tokenizer                            | MIT                                           | Editor                                           |
| xterm.js (`@xterm/xterm`, `@xterm/addon-fit`)                                                 | MIT                                           | Terminal UI                                      |
| marked                                                                                        | MIT                                           | Markdown for plugin panels                       |
| DOMPurify                                                                                     | MPL-2.0 OR Apache-2.0 (used under Apache-2.0) | Sanitising plugin Markdown                       |
| sha2, ed25519-dalek, getrandom (Rust)                                                         | MIT / Apache-2.0 / BSD-3-Clause               | Package hashes, `.opx` plugin signatures         |
| JetBrains Mono 2.304 (4 styles, `ui/src/fonts/`)                                              | SIL OFL 1.1 (`JetBrainsMono-OFL.txt`)         | Bundled code font                                |
| Theme palettes: Solarized, Nord, Gruvbox, Dracula, One Dark, Tokyo Night (colour values only) | MIT                                           | Bundled themes (`plugins/themes-core/THEMES.md`) |

Build-time only (not shipped): Vite, vite-plugin-solid, esbuild, Biome,
TypeScript, Vitest.

Icons and the Opcode logo are original artwork made for this project (no
third-party icon set).

## Data

| Data                                                                  | Source                                                                                               | License                                                                                                      | Where                                                                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| x86/x86-64 instruction forms, flags, extensions, ISA sets, CPUID bits | Intel XED datafiles, <https://github.com/intelxed/xed> at `0bcb6237345c5066726dcc08b3d87928df3b5b26` | Apache-2.0 (Copyright Intel Corporation); notice and modifications in `plugins/asm-docs/data/XED-NOTICE.txt` | `plugins/asm-docs/data/x86.json`, mnemonic lists in `plugins/lang-{nasm,gas}/grammars/` |
| Instruction descriptions, register/directive/Win64 reference          | Written for Opcode                                                                                   | MIT (this project)                                                                                           | `plugins/asm-docs/data/descriptions.json`, `reference.json`                             |

Not used, by decision (ADR-005): uops.info latency/throughput data (no
license statement; not requested, by decision, Q20), Intel SDM text, and
description datasets whose text appears derived from vendor manuals.

## Not bundled (installed on the user's machine from official sources)

GCC/MinGW-w64, binutils (GAS), GDB, NASM, CMake, Ninja, clangd (LLVM, Apache-2.0
WITH LLVM-exception), asm-lsp (BSD-2-Clause) and MSYS2 are separate processes and
are never linked into Opcode (spec §14). Toolchain Setup installs them from
MSYS2's package repositories (or winget), and the MSYS2 base installer from
its GitHub release, verified against the published SHA-256 digest.

## Packages (M5)

Opcode installs packages the user asks for; none is bundled. C/C++ packages
come from MSYS2's repositories (pacman) or are built by vcpkg
(<https://github.com/microsoft/vcpkg>, MIT), cloned on request into
`%LOCALAPPDATA%\Opcode\vcpkg`. Their licenses are shown before they are added
(the essentials list in `plugins/packages-essentials` names each one).

The assembly package registry (`registry/`):

| Package             | License                      | Where                                                                                                                                      |
| ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `opcode-gas-win64`  | MIT (this project)           | `registry/packages/opcode-gas-win64/` (bundled)                                                                                            |
| `opcode-nasm-win64` | MIT (this project)           | `registry/packages/opcode-nasm-win64/` (bundled)                                                                                           |
| NASMX               | BSD-2-Clause (NASMX authors) | not bundled: downloaded on request from <https://github.com/thlorenz/nasmx> at `35f709b4088a3a7c0222e6b28e5453c6e95e4a26`, SHA-256 checked |

The registry's sample programs (`registry/tests/`) are written for Opcode
(MIT), except `tests/nasmx/main.asm`, which uses NASMX's macros.

## Project templates

The template sources in `plugins/templates-c-cpp` and `plugins/templates-asm`
are written for Opcode (MIT) and become the user's own code. Libraries the
templates use are not bundled: GoogleTest (BSD-3-Clause), Catch2 (BSL-1.0),
SDL2 (Zlib), ASIO and Boost (BSL-1.0), CLI11 (BSD-3-Clause), fmt (MIT) and
spdlog (MIT) come from MSYS2 packages, and Dear ImGui (MIT) is downloaded by
the SDL2 template's CMake at configure time, pinned to v1.91.9b and its
SHA-256 (Q28).
