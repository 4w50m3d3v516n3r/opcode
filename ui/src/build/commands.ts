/** Build/run/view commands (spec section 6), all on the Command Bus. */

import type { UiCommand } from '../core/commands.ts';
import { notify } from '../core/notifications.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showQuickPick } from '../workbench/palette.ts';
import { basename } from '../workspace/workspace.ts';
import {
  build,
  cancelBuild,
  clearLog,
  currentProfile,
  refreshInfo,
  runBuild,
  runProgram,
  selectProfile,
} from './build.ts';

function needFile(what: string): string | undefined {
  const f = activeDoc()?.path;
  if (!f) notify({ message: tr('{0}: open a C or C++ file first.', what), severity: 'info' });
  return f;
}

async function pickProfile(args?: unknown): Promise<void> {
  const given = args && typeof args === 'object' ? (args as { profile?: unknown }).profile : undefined;
  const info = await refreshInfo();
  const profiles = info?.runProfiles ?? [];
  if (!profiles.length) {
    notify({
      message: tr('No run profiles'),
      detail: tr('Build the project first, or add a run profile to opcode.project.json.'),
      severity: 'info',
    });
    return;
  }
  if (typeof given === 'string') {
    if (!profiles.some((p) => p.name === given)) throw new Error(tr("no run profile '{0}'", given));
    selectProfile(given);
    return;
  }
  const picked = await showQuickPick(
    profiles.map((p) => ({
      id: p.name,
      value: p.name,
      label: p.name,
      description: [p.target ?? p.program, ...(p.args ?? [])].filter(Boolean).join(' '),
    })),
    { placeholder: tr('Run profile (current: {0})', currentProfile() ?? 'none') },
  );
  if (picked) selectProfile(picked.id);
}

async function viewObjectInfo(): Promise<void> {
  const { showPeInfo } = await import('./PeInfoView.tsx');
  const info = build.info ?? (await refreshInfo());
  const outputs = (info?.targets ?? []).filter((t) => t.output).map((t) => t.output as string);
  const quick = build.last?.program;
  const rank = (p: string) => (/\.exe$/i.test(p) ? 0 : /\.dll$/i.test(p) ? 1 : 2);
  const all = [...outputs, ...(quick ? [quick] : [])].sort((a, b) => rank(a) - rank(b));
  if (!all.length) {
    notify({
      message: tr('Nothing built yet'),
      detail: tr('Build first; then the executables and libraries can be inspected.'),
      severity: 'info',
    });
    return;
  }
  if (all.length === 1) return showPeInfo(all[0] as string);
  const picked = await showQuickPick(
    all.map((o) => ({ id: o, value: o, label: basename(o), description: o })),
    { placeholder: tr('Executable or library to inspect') },
  );
  if (picked) await showPeInfo(picked.id);
}

export const buildCommands: UiCommand[] = [
  { id: 'build.configure', title: 'Configure', category: 'Build', handler: () => runBuild('configure') },
  {
    id: 'build.configureFresh',
    title: 'Configure (Fresh)',
    category: 'Build',
    description: 'Drop the CMake cache and configure again (another toolchain, broken cache).',
    handler: () => runBuild('configure', { fresh: true }),
  },
  { id: 'build.build', title: 'Build', category: 'Build', handler: () => runBuild('build') },
  { id: 'build.rebuild', title: 'Rebuild', category: 'Build', handler: () => runBuild('rebuild') },
  { id: 'build.clean', title: 'Clean', category: 'Build', handler: () => runBuild('clean') },
  { id: 'build.test', title: 'Build and Run Tests (CTest)', category: 'Build', handler: () => runBuild('test') },
  { id: 'build.buildFile', title: 'Build Current File Only', category: 'Build', handler: () => runBuild('buildFile') },
  { id: 'build.clearLog', title: 'Clear Build Log', category: 'Build', handler: () => clearLog() },
  { id: 'build.cancel', title: 'Stop Build', category: 'Build', handler: () => cancelBuild() },
  {
    id: 'build.run',
    title: 'Run',
    category: 'Run',
    description: 'Build, then run the current run profile.',
    handler: () => runProgram({ build: true }),
  },
  {
    id: 'build.runWithoutBuilding',
    title: 'Run Without Building',
    category: 'Run',
    handler: () => runProgram({ build: false }),
  },
  { id: 'build.selectRunProfile', title: 'Select Run Profile', category: 'Run', handler: pickProfile },
  { id: 'build.showLog', title: 'Show Build Log', category: 'Build', handler: () => layoutActions.reveal('build-log') },
  {
    id: 'build.viewAssembly',
    title: 'View Assembly Output',
    category: 'Build',
    description: "GCC -S -fverbose-asm with the file's real flags, source interleaved (Intel syntax; AT&T toggle).",
    handler: async () => {
      const f = needFile(tr('View Assembly Output'));
      if (f) (await import('./CodeView.tsx')).showCodeView(f, 'asmIntel');
    },
  },
  {
    id: 'build.viewAssemblyAtt',
    title: 'View Assembly Output (AT&T)',
    category: 'Build',
    handler: async () => {
      const f = needFile(tr('View Assembly Output'));
      if (f) (await import('./CodeView.tsx')).showCodeView(f, 'asmAtt');
    },
  },
  {
    id: 'build.viewPreprocessed',
    title: 'View Preprocessed Output',
    category: 'Build',
    handler: async () => {
      const f = needFile(tr('View Preprocessed Output'));
      if (f) (await import('./CodeView.tsx')).showCodeView(f, 'preprocessed');
    },
  },
  {
    id: 'build.saveAssemblyAsGas',
    title: 'Save Assembly Output as GAS File',
    category: 'Build',
    handler: async (args) => {
      const path =
        args && typeof args === 'object' && 'path' in args ? String((args as { path: unknown }).path) : undefined;
      return (await import('./CodeView.tsx')).saveAsGas(path);
    },
  },
  { id: 'build.viewObjectInfo', title: 'View Object/PE Info', category: 'Build', handler: viewObjectInfo },
  { id: 'project.new', title: 'New Project…', category: 'File', handler: () => layoutActions.reveal('new-project') },
];
