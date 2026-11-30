/** Auto-update (ADR-014): check, download (signature verified), install. */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UiCommand } from '../core/commands.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { startTask } from '../core/tasks.ts';
import { showQuickPick } from './palette.ts';

interface CheckResult {
  enabled: boolean;
  available?: boolean;
  current: string;
  version?: string;
  notes?: string | null;
}

export const updatesApi = {
  check: () => invoke<CheckResult>('updates_check'),
  download: () => invoke<{ version: string; bytes: number; verified: boolean }>('updates_download'),
  install: () => invoke<void>('updates_install'),
};

async function downloadAndOffer(r: CheckResult): Promise<void> {
  const task = startTask({ title: `Downloading Opcode ${r.version}` });
  const un = await listen<{ received: number; total: number | null }>('updates://progress', (e) => {
    const { received, total } = e.payload;
    task.update({
      message: total ? `${Math.round((received / total) * 100)} %` : `${(received / 1e6).toFixed(1)} MB`,
      percent: total ? (received / total) * 100 : undefined,
    });
  });
  try {
    await updatesApi.download();
    task.finish('done', 'signature verified');
  } catch (e) {
    task.finish('failed', String(e));
    notify({ message: 'Update download failed', detail: String(e), severity: 'error' });
    return;
  } finally {
    un();
  }
  const pick = await showQuickPick(
    [
      { id: 'now', label: `Install Opcode ${r.version} and restart`, value: 'now' },
      { id: 'later', label: 'Later', value: 'later' },
    ],
    { placeholder: `Opcode ${r.version} is downloaded and verified` },
  );
  if (pick?.value === 'now') await updatesApi.install();
}

export async function checkForUpdates(opts: { quiet: boolean }): Promise<CheckResult | null> {
  let r: CheckResult;
  try {
    r = await updatesApi.check();
  } catch (e) {
    if (!opts.quiet) notify({ message: 'Update check failed', detail: String(e), severity: 'error' });
    else log.warn(`update check: ${e}`);
    return null;
  }
  if (!r.enabled) {
    if (!opts.quiet)
      notify({
        message: 'Updates are not set up',
        detail: 'Set "updates.endpoint" to the URL of your latest.json.',
        severity: 'info',
      });
    return r;
  }
  if (!r.available) {
    if (!opts.quiet) notify({ message: `Opcode ${r.current} is up to date`, severity: 'success' });
    return r;
  }
  notify({
    message: `Opcode ${r.version} is available (you have ${r.current})`,
    detail: r.notes ?? 'Run "Check for Updates" to install it.',
    severity: 'info',
  });
  if (!opts.quiet) await downloadAndOffer(r);
  return r;
}

/** At startup, only when an endpoint is configured. */
export function checkOnStartup(): void {
  if (!settings.get<string>('updates.endpoint') || settings.get<boolean>('updates.checkOnStartup') === false) return;
  setTimeout(() => void checkForUpdates({ quiet: true }), 5000);
}

export const updateCommands: UiCommand[] = [
  {
    id: 'updates.check',
    title: 'Check for Updates',
    category: 'Help',
    handler: () => checkForUpdates({ quiet: false }),
  },
];
