# {{name}}

Windows service (C++): a service with install/uninstall/start/stop commands, a service control handler and Application event log entries.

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

## Try it

- **Run in console** runs the work loop in the terminal (no administrator
  rights needed), which is the easiest way to debug the service's logic.
- To run it as a real service, open an administrator terminal and run
  `{{name}} install`, then `{{name}} start`; `{{name}} stop` and
  `{{name}} uninstall` undo it. Events appear in Event Viewer → Windows Logs →
  Application, source `{{name}}`.
- To debug the running service, use **Debug: Attach to Process…** and pick
  `{{name}}.exe`. A service running as LocalSystem can only be attached from
  Opcode started as administrator; debugging the logic in **Run in console**
  needs no rights at all.
