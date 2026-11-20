# ADR-001: Technology stack

Status: Accepted (M0)

## Context

The spec fixes the stack (Section 2). This record pins versions, notes where
we deviate and why, and records how the IDE _itself_ is built, a point the spec
leaves open.

## Decision

| Layer              | Choice                                                 | Version at M0                  |
| ------------------ | ------------------------------------------------------ | ------------------------------ |
| Shell              | Tauri                                                  | 2.12.x                         |
| Core               | Rust (edition 2024)                                    | rustc 1.100                    |
| UI                 | SolidJS + TypeScript, built with Vite                  | solid-js 1.9.x, TS 5.9, Vite 8 |
| Editor             | Monaco (core only)                                     | M1                             |
| Lint/format (TS)   | Biome                                                  | 2.x                            |
| Lint/format (Rust) | clippy + rustfmt                                       |                                |
| Unit tests (TS)    | Vitest (node environment)                              | 5.x                            |
| E2E                | tauri-driver + own W3C WebDriver client on `node:test` | see note 5                     |
| JS workspace       | npm workspaces                                         | npm 10                         |

Notes:

1. **Solid 1.9, not 2.0.** Solid 2.0 is released but `vite-plugin-solid` and
   most of the ecosystem still declare `solid-js ^1.7`. Revisit at M7.
2. **TypeScript 5.9, not 7.** TS 7 (the native port) is out, but Vite/Biome
   tooling and editor integration are still settling. Type-checking is a
   separate CI step, so switching later is cheap.
3. **npm workspaces, not pnpm.** npm ships with Node; one less tool for
   contributors. Revisit if install time becomes a problem.
4. **Building the IDE binary.** The spec bans MSVC as a _supported user
   toolchain_. Building Opcode.exe itself is a separate question. We build with
   Rust's `x86_64-pc-windows-msvc` target because that is Tauri's primary,
   best-tested Windows target, and WebView2 integration (`webview2-com`) is
   exercised there. The shipped binary links the CRT statically
   (`+crt-static`) so end users need nothing from Visual Studio at runtime.
   Contributors need either the VS Build Tools _or_ can switch to
   `x86_64-pc-windows-gnu`, which we keep compiling in CI as a secondary job
   so we are never locked to MSVC. The project owner confirmed (OPEN_QUESTIONS.md
   Q1) that the MSVC exclusion covers user toolchains only, not building
   Opcode itself.

5. **No WebdriverIO.** WebdriverIO 9 and 10 both require Node ≥ 22.23, and
   our minimum is Node 22 LTS. W3C WebDriver is plain HTTP, so `tests/e2e`
   uses a ~100-line client over `fetch`, with zero dependencies and no Node
   version constraint. Revisit if E2E needs grow beyond find/click/type/execute.

## Consequences

- Solid 1→2 and TS 5→7 migrations are known future work, not surprises.
- Two Rust targets in CI cost build minutes but keep the GNU path honest.
