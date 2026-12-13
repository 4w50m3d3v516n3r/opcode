// What the installer leaves in the registry, for update-install.mjs.
import { execFileSync } from 'node:child_process';

const UNINSTALL = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Opcode';
/** Its default value is the last install folder. The uninstaller keeps it
 *  (unless told to delete the app data), and the next installer uses it. */
const PRODUCT = 'HKCU:\\Software\\opcode\\Opcode';

const ps = (script, env = {}) =>
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`,
    ],
    {
      env: { ...process.env, ...env },
    },
  )
    .toString()
    .trim();

/** The folder of the installed Opcode, or '' when none is installed. */
export const installedIn = (key = UNINSTALL) =>
  ps(`if (Test-Path $env:KEY) { (Get-ItemProperty $env:KEY).InstallLocation }`, { KEY: key }).replace(/^"|"$/g, '');

/** The folder the next installer would use, or '' for its default. */
export const rememberedFolder = (key = PRODUCT) =>
  ps(`if (Test-Path $env:KEY) { (Get-Item $env:KEY).GetValue('') }`, { KEY: key });

/** Put back what `rememberedFolder` returned. */
export function restoreRememberedFolder(folder, key = PRODUCT) {
  ps(
    `if ($env:FOLDER) {
       if (-not (Test-Path $env:KEY)) { New-Item $env:KEY -Force | Out-Null }
       Set-Item $env:KEY $env:FOLDER
     } elseif (Test-Path $env:KEY) {
       $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:KEY.Substring(6), $true)
       $k.DeleteValue('', $false)
       $k.Close()
     }`,
    { KEY: key, FOLDER: folder },
  );
}
