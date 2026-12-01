# Opcode

> **English:** [README](README.md)

Eine Windows-IDE für C, C++ und x86/x86-64-Assembler (NASM und GAS), die
sich wie eine native Anwendung anfühlt und auf der GNU/MinGW-w64-Toolchain
aufbaut. Spezifikation: [`SPEC.md`](SPEC.md) (Englisch).

![Opcode debuggt ein C++-Programm, das NASM aufruft: Schritt pro Maschinenbefehl in sum.asm, mit Aufrufstapel und den geänderten Registern](docs/images/debug-registers.png)

**Stand: Meilensteine M0–M7 abgeschlossen.** Benutzerhandbuch:
[`docs/USER_GUIDE.de.md`](docs/USER_GUIDE.de.md) (English:
[`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)). Änderungen:
[CHANGELOG.md](CHANGELOG.md) (Englisch).

**Debuggen** (F5) verwendet GDB im DAP-Modus: Haltepunkte in C-, C++-, NASM-
und GAS-Quellen, Einzelschritte pro Zeile oder pro Maschinenbefehl, Register
(mit SIMD-Lanes und Hervorhebung der Änderungen), Speicher, der rohe Stack,
Disassembly und eine GDB-Konsole.

**Claude** (Aktivitätsleiste) verbindet sich mit Ihrem eigenen Claude Code:
Fragen Sie zu einer Markierung, einem Compilerfehler oder einem Absturz, oder
klicken Sie auf **New Plugin with Claude** und beschreiben Sie ein Plugin.
Claude Code baut es, lädt es über Opcodes MCP-Server in Opcode und
korrigiert es, bis es läuft; Sie behalten, überarbeiten oder verwerfen es.
**Plugins** verwaltet installierte Plugins (`.opx`-Dateien, URLs, Git), ihre
Berechtigungen und Statistiken. Eigene Plugins schreiben Sie mit
[`docs/PLUGIN_GUIDE.md`](docs/PLUGIN_GUIDE.md) (Englisch).

**Packages** (Aktivitätsleiste) durchsucht MSYS2 und vcpkg gemeinsam und
fügt dem Projekt eine Bibliothek hinzu: Das Paket wird installiert, und die
Änderung an `CMakeLists.txt` erscheint als Diff, bevor sie geschrieben
wird. New Project bietet „Essentials“ an (Boost, ASIO, fmt, nlohmann/json,
Catch2, …). Der Reiter Assembly installiert Makropakete aus Opcodes Registry
(`opcode-nasm-win64`, `opcode-gas-win64`, NASMX) und trägt ihre
Include-Ordner in CMake ein.

**New Project** (Strg+Umschalt+N) legt CMake-Projekte aus 21 Vorlagen an (C,
C++, NASM und GAS; x64 und x86). Bauen mit Strg+Umschalt+B, starten mit
Strg+F5; View Assembly Output zeigt die Intel- oder AT&T-Ausgabe von GCC
neben dem Quelltext.

Beim ersten Start findet oder installiert **Toolchain Setup** MSYS2 mit GCC,
GDB, NASM, CMake, Ninja und clangd und prüft die Werkzeuge, indem es kleine
Programme baut, startet und debuggt. Die Installer laufen auch von Hand:
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Install-Toolchains.ps1 -Components msys2,gcc,cmake,nasm,clangd`.

## Dokumentation

- [Benutzerhandbuch](docs/USER_GUIDE.de.md)
- [Architektur](docs/ARCHITECTURE.md) (Englisch)
- [Architekturentscheidungen](docs/adr/README.md) (Englisch)
- [Offene Fragen und Risiken](docs/OPEN_QUESTIONS.md) (Englisch)
- [Releases erstellen](docs/RELEASING.md) (Englisch)

## Entwickeln

Voraussetzungen: Windows 11, Node 22+, Rust stable und die Visual Studio
Build Tools (Workload C++, für das MSVC-Rust-Target; siehe ADR-001 §4).

```powershell
npm install
npm run dev              # App mit Hot Reload (Vite + cargo)
```

| Aufgabe              | Befehl                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Lint (Biome + tsc)   | `npm run lint`                                                                                                                        |
| UI-Unit-Tests        | `npm test`                                                                                                                            |
| Rust-Tests           | `npm run test:rust`                                                                                                                   |
| Release-Binary       | `npm run build:nobundle` → `target/release/opcode.exe`                                                                                |
| Installer (NSIS)     | `npm run build`                                                                                                                       |
| E2E                  | einmal `cargo install tauri-driver`, dann `npm run test:e2e` (lädt den passenden msedgedriver)                                        |
| Startzeit-Benchmark  | `npm run bench:startup` (Budget 800 ms)                                                                                               |
| Lizenzprüfung        | `npm run check:licenses`                                                                                                              |
| Plugins bündeln      | `npm run build:plugins` (läuft bei dev/build automatisch)                                                                             |
| Installer-Tests      | `powershell -NoProfile -Command "Invoke-Pester scripts\setup"`                                                                        |
| Echte Toolchain      | `cargo test -p opcode-toolchain --test real_toolchain -- --ignored --nocapture`                                                       |
| NASM-Debug-Infos     | `cargo test -p opcode-nasm-dwarf --test gdb -- --ignored --nocapture` (GDB läuft schrittweise durch NASM, x64 + x86)                  |
| Farbschemata         | `node scripts/build-themes.mjs` (erzeugt die Paletten-Schemata neu)                                                                   |
| Installer + Updates  | `npm run build` mit dem Updater-Schlüssel (`docs/RELEASING.md`); `node tests/e2e/update-install.mjs`                                  |
| Plugin-API-Doku      | `npm run docs:api` (erzeugt `docs/api/README.md` aus den Typdefinitionen)                                                             |
| Claude (echt)        | `set OPCODE_E2E_REAL_CLAUDE=1`, dann `node --test tests/e2e/m6-real.test.mjs` (verwendet Ihr Claude Code)                             |
| Assembler-Registry   | `cargo test -p opcode-pkg --test registry -- --ignored --nocapture` (jeder Eintrag wird installiert, assembliert, gelinkt, gestartet) |
| Vorlagen-Abnahme     | `cargo test -p opcode-build --test templates -- --ignored --nocapture` (jede Vorlage, Architektur und Variante)                       |
| Opcode-Datenbank     | `npm run build:opcode-db` (nur wenn sich der XED-Stand ändert; die Ausgabe wird eingecheckt)                                          |
| Handbuch-Screenshots | `node tests/e2e/screenshots.mjs [name …]` (erzeugt `docs/images/` neu)                                                                |

`OPCODE_HOME` lässt die App einen anderen Profilordner verwenden (Standard
`%APPDATA%\Opcode`); die Tests bleiben damit isoliert.

## Aufbau

```
core/opcode-core   Rust: Command Bus, Einstellungen, Plugin-Manifeste (ohne Tauri)
core/opcode-app    Rust: Tauri-Hülle, IPC, Schema opcode-plugin://
core/opcode-toolchain  Rust: Toolchain-Erkennung, Prüfungen, toolchains.json
core/opcode-build  Rust: Projektmodell, CMake, Build-Pläne, Ansichten, Vorlagen
core/opcode-nasm-dwarf  Rust: DWARF-Zeilentabellen für NASM-Objekte (ADR-010)
core/opcode-dap    Rust: GDB-DAP-Sitzungen und ergänzende Anfragen (ADR-002)
core/opcode-pkg    Rust: MSYS2/vcpkg-Pakete, CMake-Änderungen, Assembler-Registry (ADR-012)
ui/                SolidJS-Oberfläche: Hülle, Docking, Palette, Plugin-Host, Setup-Assistent
plugin-api/        @opcode/api: Typdefinitionen, Manifest-Schema, Worker-Laufzeit
plugins/           mitgelieferte Plugins (Sprachen, asm-docs, Toolchains, Vorlagen, Essentials, Farbschemata)
registry/          Registry für Assembler-Pakete: index.json, eigene Pakete, Beispiele
scripts/           Installer (Install-*.ps1), Benchmark, Lizenzprüfung
tests/e2e/         E2E-Suite mit tauri-driver
docs/              Architektur, ADRs, offene Fragen
```
