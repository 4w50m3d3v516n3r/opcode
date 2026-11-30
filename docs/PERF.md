# Performance audit (M7)

Every budget of spec section 1, measured on the development machine
(Windows 11, RTX 3060, 60 Hz display, local console) with the release build,
2026-11-30.

| Budget                                             | Measured                                                                         | How                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Cold start to interactive editor < 800 ms          | median 547 ms, p95 736 ms (15 runs)                                              | `scripts/Measure-Startup.ps1` (CI, budget enforced)         |
| Keystroke → paint < 16 ms p99                      | editor work p50 1.6 ms, p99 5.5 ms; 298/299 keystrokes painted in the next frame | `m1.test.mjs` (ADR-008)                                     |
| Open 100k-line file < 300 ms, 60+ fps scrolling    | 114 ms; scroll frame median 16.6 ms, p95 18.1 ms                                 | `m1.test.mjs`                                               |
| Idle RAM < 300 MB (one small project)              | 139 MB private working set (Opcode + 6 WebView2 processes)                       | `perf.test.mjs`                                             |
| Incremental build trigger → compiler start < 50 ms | median 3.3 ms (5 builds)                                                         | `perf.test.mjs` (`triggerToSpawnMs` in every build summary) |
| Plugin hot reload < 500 ms                         | median 11 ms, max 14 ms                                                          | `perf.test.mjs`                                             |

Notes:

- Idle RAM counts Opcode and its WebView2 processes, as decided at M0;
  language servers (clangd: about 9 MB at idle) and compilers belong to the
  toolchain and run only when used.
- Over Remote Desktop (about 30 Hz) the frame-based tests in `m1.test.mjs`
  fail by construction; they need a local display.
- The keystroke budget is measured as the editor's own work per keystroke
  plus presentation in the next frame (ADR-008); WebView2's compositor adds a
  constant presentation delay that applies to every web-based editor.
