# ADR-014: Installer and auto-update

Status: Accepted (M7)

## Context

Spec M7: an installer (MSIX or NSIS via the Tauri bundler) with
auto-update. Decided with the project owner: the update URL is a setting
(empty = no updates), the updater key lives outside the repository, the
full flow is verified against a local server, and the installer ships
without an Authenticode signature until a code-signing certificate exists.

## Decision

1. **NSIS, per user.** Tauri's NSIS bundle (`npm run build`): no
   administrator rights, updates without UAC prompts. MSIX was not chosen:
   it requires a signing certificate to install at all and restricts the
   process model (Opcode starts toolchains, language servers, GDB and
   Claude Code as ordinary child processes and writes to MSYS2 folders).
2. **Updates: Tauri's updater plugin** with Opcode's minisign public key in
   `tauri.conf.json`. `updates.endpoint` names a static `latest.json`
   (version, notes, per-platform URL and signature); `updates.checkOnStartup`
   checks five seconds after start. **Check for Updates** checks, downloads
   (with progress), and installs after the user confirms; the installer runs
   passively and Opcode restarts into the new version.
3. **Integrity.** Every package is verified against the public key before it
   runs, and Tauri's signature covers the version: an endpoint cannot pass
   an old (or different) release off as a new one. The updater plugin's
   global "allow plain HTTP" switch is on, but Opcode itself only accepts an
   HTTPS endpoint and HTTPS download URL, with plain HTTP only for
   localhost (testing).
4. **Keys.** `opcode.exe` never sees the private key. It is generated with
   `release\New-UpdaterKey.ps1` (`npx tauri signer generate`) into
   `%USERPROFILE%\.opcode\updater.key`, encrypted with a random password
   that is stored DPAPI-protected for the release account, and read from
   `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` at
   bundle time (`docs/RELEASING.md`). Losing the key or its password means
   existing installs can no longer be updated: back both up. (The first key,
   used for 0.1.0, had an empty password and was replaced on 2026-12-01.)
5. **Authenticode** is optional at build time (`bundle.windows.certificateThumbprint`
   or a `signCommand`); until then Windows SmartScreen warns on first run.

## Consequences and known issues

- Verified on Windows 11: a silently installed 0.1.0 found 0.1.1 on a local
  server, downloaded and verified it, installed it passively and was
  replaced; the uninstaller removed it and its registry entry
  (`tests/e2e/update-install.mjs`). Automated E2E covers check, download and
  verification, a tampered signature, an up-to-date check and a refused
  plain-HTTP endpoint (`tests/e2e/m7.test.mjs`).
- **Install folder.** Tauri's per-user default is
  `%LOCALAPPDATA%\Opcode`, which is also where Opcode keeps its local data
  (logs, vcpkg, asm packages, quick builds). The uninstaller deletes only
  the files it installed and removes the folder only when empty, so data
  survives; but the two should be separated, either with a custom NSIS
  template (install to `%LOCALAPPDATA%\Programs\Opcode`) or by moving the
  data folder. Tracked as Q37.
- No delta updates: each update is the full installer (about 6 MB).
