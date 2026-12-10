// Performance budgets (spec section 1) that need the running app:
//   idle RAM < 300 MB (Opcode + its WebView2 processes; language servers and
//   compilers are the toolchain's, Q-decision M0), incremental build trigger
//   → compiler process start < 50 ms, plugin hot reload < 500 ms.
// Cold start is measured by scripts/Measure-Startup.ps1; keystroke latency
// and the 100k-line file by m1.test.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { APP, launch, PERF_SKIP } from './harness.mjs';

const HAVE_GCC = existsSync('C:\\msys64\\ucrt64\\bin\\gcc.exe');
const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);

/** Private working set (MB) of the app and its WebView2 processes. */
function ideMemoryMb() {
  const ps = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath
$app = $all | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq '${APP.replace(/'/g, "''")}') }
$ids = New-Object System.Collections.Generic.HashSet[int]
foreach ($a in $app) { [void]$ids.Add([int]$a.ProcessId) }
do {
  $n = $ids.Count
  foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $p.Name -match '^(msedgewebview2|opcode)\\.exe$') { [void]$ids.Add([int]$p.ProcessId) } }
} while ($ids.Count -ne $n)
$perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids.Contains([int]$_.IDProcess) }
$bytes = ($perf | Measure-Object -Property WorkingSetPrivate -Sum).Sum
# Raw integers: no locale formatting (a German decimal comma broke parsing).
"$([int64]$bytes) $($ids.Count)"`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps]).toString().trim();
  const [bytes, count] = out.split(' ');
  return { mb: Math.round(Number(bytes) / 1024 / 102.4) / 10, processes: Number(count) };
}

describe('performance budgets', { skip: PERF_SKIP }, () => {
  let app;
  let d;
  let dir;

  before(async () => {
    app = await launch((h) => {
      mkdirSync(join(h, 'small'), { recursive: true });
      writeFileSync(join(h, 'small', 'main.c'), '#include <stdio.h>\nint main(void) { puts("perf"); return 0; }\n');
    });
    d = app.driver;
    dir = join(app.home, 'small');
    await ipc(d, 'workspace_open', { path: dir });
    await d.run('file.open', { path: join(dir, 'main.c') });
    await d.waitFor('.monaco-editor', { timeout: 20000 });
  });
  after(async () => {
    await app?.close();
  });

  it('idle RAM with a small project open is under 300 MB', async () => {
    await new Promise((r) => setTimeout(r, 10_000)); // let startup work settle
    const m = ideMemoryMb();
    console.log(`[perf] idle RAM: ${m.mb} MB private working set in ${m.processes} processes (Opcode + WebView2)`);
    assert.ok(m.processes >= 2, 'found the app and its WebView2 processes');
    assert.ok(m.mb < 300, `${m.mb} MB`);
  });

  it('incremental build: trigger → compiler process start under 50 ms', { skip: !HAVE_GCC && 'no GCC' }, async () => {
    const reports = await ipc(d, 'toolchains_detect', { hints: { includeX86: false, searchDefaults: true } });
    const env = reports.find(
      (r) => r.environment.root?.toLowerCase() === 'c:\\msys64' && r.environment.subsystem === 'ucrt64',
    );
    await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
    const file = join(dir, 'main.c');
    const first = await ipc(d, 'build_run', { args: { action: 'build', file } });
    assert.equal(first.ok, true, JSON.stringify(first));
    const samples = [];
    for (let i = 0; i < 5; i++) {
      writeFileSync(file, `#include <stdio.h>\nint main(void) { puts("perf ${i}"); return 0; }\n`);
      const r = await ipc(d, 'build_run', { args: { action: 'build', file } });
      assert.equal(r.ok, true);
      samples.push(r.triggerToSpawnMs);
    }
    samples.sort((a, b) => a - b);
    const median = samples[2];
    console.log(
      `[perf] build trigger → compiler start: median ${median.toFixed(1)} ms (${samples.map((s) => s.toFixed(1)).join(', ')})`,
    );
    assert.ok(median < 50, `${median} ms`);
  });

  it('plugin hot reload is under 500 ms', async () => {
    await d.run('plugins.reload', { plugin: 'hello' }); // warm (first activation fetches the worker)
    const samples = [];
    for (let i = 0; i < 5; i++) samples.push(await d.run('plugins.reload', { plugin: 'hello' }));
    samples.sort((a, b) => a - b);
    console.log(`[perf] plugin hot reload: median ${samples[2].toFixed(0)} ms, max ${samples[4].toFixed(0)} ms`);
    assert.ok(samples[4] < 500, `${samples[4]} ms`);
  });
});
