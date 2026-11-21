# Opcode

A native-feeling Windows IDE for C, C++ and x86/x86-64 assembly (NASM and
GAS), built on the GNU/MinGW-w64 toolchain. Spec: [`SPEC.md`](SPEC.md).

**Status: Milestone M1 (editor & languages) complete.** See [CHANGELOG.md](CHANGELOG.md).

## Docs

- [Architecture](docs/ARCHITECTURE.md)
- [Architecture decisions](docs/adr/README.md)
- [Open questions & risks](docs/OPEN_QUESTIONS.md)

## Develop

Requirements: Windows 11, Node 22+, Rust stable, and the Visual Studio Build
Tools (C++ workload, for the MSVC Rust target; see ADR-001 §4).

```powershell
npm install
npm run dev              # app with hot reload (Vite + cargo)
```

| Task               | Command                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Lint (Biome + tsc) | `npm run lint`                                                                                   |
| UI unit tests      | `npm test`                                                                                       |
| Rust tests         | `npm run test:rust`                                                                              |
| Release binary     | `npm run build:nobundle` → `target/release/opcode.exe`                                           |
| Installer (NSIS)   | `npm run build`                                                                                  |
| E2E                | `cargo install tauri-driver` once, then `npm run test:e2e` (downloads the matching msedgedriver) |
| Startup benchmark  | `npm run bench:startup` (budget 800 ms)                                                          |
| License check      | `npm run check:licenses`                                                                         |
| Bundle plugins     | `npm run build:plugins` (run by dev/build automatically)                                         |
| Opcode database    | `npm run build:opcode-db` (only when the XED pin changes; output is committed)                   |

`OPCODE_HOME` points the app at a different profile folder (default
`%APPDATA%\Opcode`), which tests use to stay isolated.

## Layout

```
core/opcode-core   Rust: command bus, settings, plugin manifests (no Tauri)
core/opcode-app    Rust: Tauri shell, IPC, opcode-plugin:// scheme
ui/                SolidJS UI: shell, dock, palette, plugin host
plugin-api/        @opcode/api: typings, manifest schema, worker runtime
plugins/           bundled plugins (hello, themes-core)
scripts/           benchmark and license check
tests/e2e/         tauri-driver E2E suite
docs/              architecture, ADRs, open questions
```
