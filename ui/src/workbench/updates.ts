/** Auto-update (ADR-014): check, download (signature verified), install. */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UiCommand } from '../core/commands.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { startTask } from '../core/tasks.ts';
import { tr } from '../i18n/i18n.ts';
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
  const task = startTask({ title: tr('Downloading Opcode {0}', r.version) });
  const un = await listen<{ received: number; total: number | null }>('updates://progress', (e) => {
    const { received, total } = e.payload;
    task.update({
      message: total ? `${Math.round((received / total) * 100)} %` : `${(received / 1e6).toFixed(1)} MB`,
      percent: total ? (received / total) * 100 : undefined,
    });
  });
  try {
    await updatesApi.download();
    task.finish('done', tr('signature verified'));
  } catch (e) {
    task.finish('failed', String(e));
    notify({ message: tr('Update download failed'), detail: String(e), severity: 'error' });
    return;
  } finally {
    un();
  }
  const pick = await showQuickPick(
    [
      { id: 'now', label: tr('Install Opcode {0} and restart', r.version), value: 'now' },
      { id: 'later', label: tr('Later'), value: 'later' },
    ],
    { placeholder: tr('Opcode {0} is downloaded and verified', r.version) },
  );
  if (pick?.value === 'now') await updatesApi.install();
}

export async function checkForUpdates(opts: { quiet: boolean }): Promise<CheckResult | null> {
  let r: CheckResult;
  try {
    r = await updatesApi.check();
  } catch (e) {
    if (!opts.quiet) notify({ message: tr('Update check failed'), detail: String(e), severity: 'error' });
    else log.warn(`update check: ${e}`);
    return null;
  }
  if (!r.enabled) {
    if (!opts.quiet)
      notify({
        message: tr('Updates are not set up'),
        detail: tr('Set "updates.endpoint" to the URL of your latest.json.'),
        severity: 'info',
      });
    return r;
  }
  if (!r.available) {
    if (!opts.quiet) notify({ message: tr('Opcode {0} is up to date', r.current), severity: 'success' });
    return r;
  }
  notify({
    message: tr('Opcode {0} is available (you have {1})', r.version, r.current),
    detail: r.notes ?? tr('Run "Check for Updates" to install it.'),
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
