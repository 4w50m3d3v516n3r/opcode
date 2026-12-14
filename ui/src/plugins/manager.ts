/** Plugin Manager actions (spec section 11): install, enable/disable,
 *  uninstall, approve permissions, self-tests, and bisect. */

import type { TestResult } from '@opcode/api';
import type { UiCommand } from '../core/commands.ts';
import { ipc } from '../core/ipc.ts';
import { ZONES } from '../core/layout.ts';
import { append } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { tr } from '../i18n/i18n.ts';
import { layout, layoutActions } from '../workbench/layoutStore.ts';
import { showInputBox, showQuickPick } from '../workbench/palette.ts';
import { disabledPlugins, pluginHost, pluginViews } from './host.ts';

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function rescan(): Promise<void> {
  // The core emits plugins://changed, which re-applies the set.
  await ipc.pluginsRescan();
}

async function confirm(question: string, yes: string): Promise<boolean> {
  const p = await showQuickPick(
    [
      { id: 'yes', label: yes, value: true },
      { id: 'no', label: tr('Cancel'), value: false },
    ],
    { placeholder: question },
  );
  return p?.value === true;
}

export async function install(source: { path?: string; url?: string; git?: string }): Promise<string | null> {
  try {
    let r = await ipc.pluginsInstall(source);
    if (r.needsConfirmation === 'unsigned') {
      if (
        !(await confirm(
          tr('This plugin is not signed: nobody vouches for who made it. Install anyway?'),
          tr('Install unsigned'),
        ))
      )
        return null;
      r = await ipc.pluginsInstall({ ...source, allowUnsigned: true });
    }
    const sig =
      r.signature.status === 'trusted'
        ? tr('signed by {0} (trusted)', r.signature.publisher)
        : r.signature.status === 'untrusted'
          ? tr('signed by "{0}" (key not in your trusted publishers)', r.signature.publisher)
          : tr('unsigned');
    notify({
      message: tr('Installed {0} {1}', r.name, r.version),
      detail: [sig, r.permissions.length ? tr('Requests {0}: approve it in Plugins.', r.permissions.join(', ')) : '']
        .filter(Boolean)
        .join('\n'),
      severity: 'success',
    });
    return r.id;
  } catch (e) {
    notify({ message: tr('Plugin installation failed'), detail: msg(e), severity: 'error' });
    return null;
  }
}

export async function installFromFile(): Promise<void> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: false, filters: [{ name: tr('Opcode plugin'), extensions: ['opx'] }] });
  if (typeof picked === 'string') await install({ path: picked });
}

export async function setDisabled(id: string, disabled: boolean): Promise<void> {
  const list = disabledPlugins().filter((x) => x !== id);
  await settings.set('plugins.disabled', disabled ? [...list, id] : list);
  await rescan();
}

/**
 * Delete an installed or development plugin for good (not just disable it):
 * its folder and stored data go to the Recycle Bin, its permission grant and
 * its entry in `plugins.disabled` are removed, its windows close. The core
 * rescans, which stops the plugin and refreshes the plugin list.
 */
export async function uninstall(id: string): Promise<void> {
  const p = pluginHost.list().find((x) => x.manifest.id === id);
  const name = p?.manifest.name ?? id;
  if (
    !(await confirm(
      tr("Delete '{0}' ({1})? Its folder and stored data go to the Recycle Bin.", name, id),
      tr('Delete {0}', name),
    ))
  )
    return;
  try {
    await ipc.pluginsUninstall(id);
  } catch (e) {
    notify({ message: tr('Could not delete {0}', name), detail: msg(e), severity: 'error' });
    return;
  }
  const open = ZONES.flatMap((z) => layout[z].groups.flatMap((g) => g.panels));
  for (const panelId of open) if (panelId.startsWith(`plugin:${id}:`)) layoutActions.close(panelId);
  if (disabledPlugins().includes(id))
    await settings.set(
      'plugins.disabled',
      disabledPlugins().filter((x) => x !== id),
    );
  notify({ message: tr('Deleted {0}', name), severity: 'info' });
}

export async function runTests(id: string): Promise<TestResult[]> {
  const results = await pluginHost.runTests(id);
  const ch = `Plugin: ${id}`;
  for (const r of results)
    append(
      ch,
      r.ok ? 'info' : 'error',
      `test ${r.ok ? 'passed' : 'FAILED'}: ${r.name}${r.error ? ` — ${r.error}` : ''}`,
    );
  const failed = results.filter((r) => !r.ok).length;
  notify({
    message: results.length
      ? tr('{0}: {1}/{2} tests passed', id, results.length - failed, results.length)
      : tr('{0} has no tests (export const tests = { … })', id),
    severity: failed ? 'error' : 'success',
  });
  return results;
}

// ---- bisect ----

/**
 * Find the plugin behind a problem by halving: disable half of the
 * candidates, ask whether the problem is still there, repeat. The original
 * enabled/disabled state is restored at the end.
 */
export async function bisect(): Promise<string | null> {
  const original = disabledPlugins();
  let candidates = pluginHost
    .list()
    .filter((p) => !p.bundled && p.manifest.main && !original.includes(p.manifest.id))
    .map((p) => p.manifest.id);
  if (candidates.length === 0) {
    notify({
      message: tr('Nothing to bisect'),
      detail: tr('No enabled third-party plugins with code.'),
      severity: 'info',
    });
    return null;
  }
  let culprit: string | null = null;
  try {
    while (candidates.length > 1) {
      const half = candidates.slice(0, Math.ceil(candidates.length / 2));
      await settings.set('plugins.disabled', [...original, ...half]);
      await rescan();
      const a = await showQuickPick(
        [
          { id: 'gone', label: tr('The problem is gone'), value: 'gone' },
          { id: 'still', label: tr('The problem is still there'), value: 'still' },
          { id: 'stop', label: tr('Stop bisecting'), value: 'stop' },
        ],
        { placeholder: tr('Bisect: {0} of {1} plugins disabled. Check, then answer.', half.length, candidates.length) },
      );
      if (!a || a.value === 'stop') return null;
      candidates = a.value === 'gone' ? half : candidates.slice(half.length);
    }
    culprit = candidates[0] ?? null;
  } finally {
    await settings.set('plugins.disabled', original);
    await rescan();
  }
  if (culprit) {
    const off = await confirm(tr("Bisect found '{0}'. Disable it?", culprit), tr('Disable {0}', culprit));
    if (off) await setDisabled(culprit, true);
    else notify({ message: tr("Bisect found '{0}'", culprit), severity: 'info' });
  }
  return culprit;
}

async function pick(placeholder: string, filter: (id: string) => boolean = () => true): Promise<string | undefined> {
  const items = pluginHost
    .list()
    .filter((p) => filter(p.manifest.id))
    .map((p) => ({ id: p.manifest.id, label: p.manifest.name, description: p.manifest.id, value: p.manifest.id }));
  return (await showQuickPick(items, { placeholder }))?.id;
}

function argId(args: unknown): string | undefined {
  const v = (args as { plugin?: unknown } | null)?.plugin;
  return typeof v === 'string' ? v : undefined;
}

export const pluginManagerCommands: UiCommand[] = [
  {
    id: 'plugins.install',
    title: 'Install Plugin from File…',
    category: 'Plugins',
    description: 'Install an .opx package. Args: { "path": "<file>" }',
    handler: async (args) => {
      const path = (args as { path?: string } | null)?.path;
      if (path) return install({ path });
      await installFromFile();
    },
  },
  {
    id: 'plugins.installFromUrl',
    title: 'Install Plugin from URL…',
    category: 'Plugins',
    handler: async () => {
      const url = await showInputBox({ prompt: tr('https URL of an .opx package') });
      if (url) await install({ url: url.trim() });
    },
  },
  {
    id: 'plugins.installFromGit',
    title: 'Install Plugin from Git Repository…',
    category: 'Plugins',
    handler: async () => {
      const git = await showInputBox({ prompt: tr('Git repository (https) with plugin.json at its root') });
      if (git) await install({ git: git.trim() });
    },
  },
  {
    id: 'plugins.approve',
    title: 'Approve Plugin Permissions',
    category: 'Plugins',
    handler: async (args) => {
      const id =
        argId(args) ?? (await pick(tr('Plugin to approve'), (i) => pluginViews[i]?.status === 'needs-approval'));
      if (!id) return;
      await pluginHost.approve(id);
      await pluginHost.activate(id).catch(() => {});
    },
  },
  {
    id: 'plugins.disable',
    title: 'Disable Plugin',
    category: 'Plugins',
    handler: async (args) => {
      const id = argId(args) ?? (await pick(tr('Plugin to disable'), (i) => !disabledPlugins().includes(i)));
      if (id) await setDisabled(id, true);
    },
  },
  {
    id: 'plugins.enable',
    title: 'Enable Plugin',
    category: 'Plugins',
    handler: async (args) => {
      const id = argId(args) ?? (await pick(tr('Plugin to enable'), (i) => disabledPlugins().includes(i)));
      if (id) await setDisabled(id, false);
    },
  },
  {
    id: 'plugins.uninstall',
    title: 'Delete Plugin…',
    category: 'Plugins',
    handler: async (args) => {
      const id =
        argId(args) ??
        (await pick(tr('Plugin to delete'), (i) => !pluginHost.list().find((p) => p.manifest.id === i)?.bundled));
      if (id) await uninstall(id);
    },
  },
  {
    id: 'plugins.runTests',
    title: 'Run Plugin Tests',
    category: 'Plugins',
    description: 'Run a plugin\'s `tests` export inside the IDE. Args: { "plugin": "<id>" }',
    handler: async (args) => {
      const id = argId(args) ?? (await pick(tr('Plugin to test')));
      if (id) return runTests(id);
    },
  },
  {
    id: 'plugins.bisect',
    title: 'Bisect Plugins (find the plugin causing a problem)',
    category: 'Plugins',
    handler: () => bisect(),
  },
];
