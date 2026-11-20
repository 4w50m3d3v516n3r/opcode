# Third-party code and data

Automated checks: `npm run check:licenses` (npm packages, allowlist in
`scripts/check-licenses.mjs`) and `cargo deny check` (Rust crates, allowlist in
`deny.toml`). CI fails on any license outside these lists.

## Bundled into Opcode

| Component | License | Use |
|---|---|---|
| Tauri, wry, tao and their Rust dependencies | MIT / Apache-2.0 | App shell |
| SolidJS | MIT | UI framework |
| @tauri-apps/api | MIT / Apache-2.0 | IPC bindings |
| jsonschema (Rust) | MIT | Settings and manifest validation |
| serde, serde_json, semver, thiserror, tokio | MIT / Apache-2.0 | Core |

Icons and the Opcode logo are original artwork made for this project (no
third-party icon set).

## Not bundled (installed on the user's machine from official sources)

GCC/MinGW-w64, binutils (GAS), GDB, NASM, CMake, Ninja, clangd and MSYS2 are
separate processes and are never linked into Opcode (spec §14). They arrive
with M2.

## Data sources (planned)

The opcode database (M1) will list each source and its license here before any
data is added (see OPEN_QUESTIONS.md Q7).
