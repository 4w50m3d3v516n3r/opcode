# Releasing Opcode

## Once: the updater key

```powershell
.\release\New-UpdaterKey.ps1
```

It generates a minisign key pair in `%USERPROFILE%\.opcode\` protected by a
random 32-character password, stores the password encrypted for your
Windows account (DPAPI) in `updater.key.password`, writes the public key
into `core/opcode-app/tauri.conf.json` → `plugins.updater.pubkey` (commit
it), and puts the password on the clipboard.

**Save the password in your password manager and back up `updater.key`.**
Installs only accept updates signed with this key; without the key and its
password, no update can be signed again. `updater.key.password` only works
for this Windows account on this machine, so it is not a backup.

An existing key is moved aside (`updater.key.old-<timestamp>`), never
deleted. A new key means that installs trusting the old public key cannot
verify the next update: their users install it by hand once.

## Each release

1. Set the version in `core/opcode-app/tauri.conf.json` (`version`) and
   `Cargo.toml` (`[workspace.package] version`), and add the CHANGELOG entry.
2. Build the installer and its update signature. `release\New-Release.ps1`
   does this (see `release/README.md`); by hand:

   ```powershell
   $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.opcode\updater.key"
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '<the key password>'
   npm run build
   ```

   Without `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, Tauri asks for the password
   at the end of the build. PowerShell removes an environment variable set
   to `''`, so a key with an empty password always prompts.

   `npm run build` first builds the refactoring engine
   (`npm run build:refactord`) and bundles it with its LLVM DLLs (ADR-016).
   It needs the MSYS2 UCRT64 packages once:

   ```powershell
   C:\msys64\usr\bin\pacman.exe -S --needed mingw-w64-ucrt-x86_64-llvm mingw-w64-ucrt-x86_64-clang mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja
   ```

   Output: `target/release/bundle/nsis/Opcode_<v>_x64-setup.exe` (about
   49 MB) and `…setup.exe.sig`.

3. Upload the installer and publish `latest.json` at the URL users set in
   `updates.endpoint` (HTTPS):

   ```json
   {
     "version": "0.2.0",
     "notes": "What changed",
     "pub_date": "2027-01-15T12:00:00Z",
     "platforms": {
       "windows-x86_64": {
         "signature": "<contents of Opcode_0.2.0_x64-setup.exe.sig>",
         "url": "https://example.org/opcode/Opcode_0.2.0_x64-setup.exe"
       }
     }
   }
   ```

4. Optional Authenticode signing: set `bundle.windows.certificateThumbprint`
   (certificate in the Windows store) or `bundle.windows.signCommand` before
   step 2.

## Testing the update path

- `tests/e2e/m7.test.mjs` (in `npm run test:e2e`) needs an update package one
  version above the current one in `target/update-test/`: build once with the
  version raised by one patch level and copy the `setup.exe` and `.sig`
  there. Rebuild it after a new updater key: the app only accepts packages
  signed with the key whose public half it was built with.
- `node tests/e2e/update-install.mjs` runs the whole cycle on this machine:
  installs the current version into a temporary folder, updates it from a
  local server, checks the result, and uninstalls. It refuses to run where
  Opcode is installed, and leaves the installer's remembered folder as it was.
