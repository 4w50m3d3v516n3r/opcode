/** Program arguments typed in the debug toolbar: per project and run profile,
 * remembered across restarts. Empty means "the run profile's own arguments". */
import { createSignal } from 'solid-js';
import { build, currentProfile } from '../build/build.ts';
import { splitArgs } from './argv.ts';

export { quoteArg, splitArgs } from './argv.ts';

const KEY = 'opcode.debug.programArgs';

function load(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

const [all, setAll] = createSignal<Record<string, string>>(load());

function slot(): string {
  return `${build.info?.project?.root ?? ''}|${currentProfile() ?? ''}`.toLowerCase();
}

/** The arguments as typed, for the current project and run profile. */
export function programArgsText(): string {
  return all()[slot()] ?? '';
}

export function setProgramArgsText(text: string): void {
  const next = { ...all() };
  if (text.trim()) next[slot()] = text;
  else delete next[slot()];
  setAll(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
}

/** The run profile's own arguments (opcode.project.json), shown as the hint. */
export function profileArgs(): string[] {
  const name = currentProfile();
  return build.info?.runProfiles.find((p) => p.name === name)?.args ?? [];
}

/** Arguments that replace the run profile's, or undefined to keep them. */
export function programArgsOverride(): string[] | undefined {
  const t = programArgsText();
  return t.trim() ? splitArgs(t) : undefined;
}
