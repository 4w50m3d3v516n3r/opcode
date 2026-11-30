# Releasing Opcode

## Once: the updater key

```powershell
npx tauri signer generate -w "$env:USERPROFILE\.opcode\updater.key" --ci -p ""
```

The public key (`updater.key.pub`) goes into
`core/opcode-app/tauri.conf.json` → `plugins.updater.pubkey`. Keep the
private key out of the repository and back it up: installs can only be
updated with packages signed by it.

## Each release

1. Set the version in `core/opcode-app/tauri.conf.json` (`version`) and
   `Cargo.toml` (`[workspace.package] version`), and add the CHANGELOG entry.
2. Build the installer and its update signature:

   ```powershell
   $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.opcode\updater.key"
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
   npm run build
   ```

   Output: `target/release/bundle/nsis/Opcode_<v>_x64-setup.exe` and
   `…setup.exe.sig`.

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
  there.
- `node tests/e2e/update-install.mjs` runs the whole cycle on this machine:
  installs the current version into a temporary folder, updates it from a
  local server, checks the result, and uninstalls.
