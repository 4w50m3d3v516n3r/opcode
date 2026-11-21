/** Quick pick / command palette state. One session at a time. */
import { createSignal } from 'solid-js';
import { commandList, run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { keyFor } from './keys.ts';

export interface QuickPickItem<T = unknown> {
  id: string;
  label: string;
  /** Muted prefix shown before the label (e.g. command category). */
  prefix?: string;
  description?: string;
  keybinding?: string;
  value: T;
}

export interface QuickPickSession {
  placeholder: string;
  items: QuickPickItem[];
  activeId?: string;
  onActive?: (item: QuickPickItem | undefined) => void;
  resolve: (item: QuickPickItem | undefined) => void;
  /** Free-text input mode: Enter resolves with the typed text. */
  input?: { value: string; validate?: (v: string) => string | null; resolveText: (v: string | undefined) => void };
}

/** Ask for a line of text (rename, new file name, …). */
export function showInputBox(opts: {
  prompt: string;
  value?: string;
  validate?: (v: string) => string | null;
}): Promise<string | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    const done = (v: string | undefined) => {
      setSession(null);
      resolve(v);
    };
    setSession({
      placeholder: opts.prompt,
      items: [],
      resolve: () => done(undefined),
      input: { value: opts.value ?? '', validate: opts.validate, resolveText: done },
    });
  });
}

const [session, setSession] = createSignal<QuickPickSession | null>(null);

export { session as paletteSession };

export function showQuickPick<T>(
  items: QuickPickItem<T>[],
  opts: { placeholder: string; activeId?: string; onActive?: (item: QuickPickItem<T> | undefined) => void },
): Promise<QuickPickItem<T> | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    setSession({
      placeholder: opts.placeholder,
      items: items as QuickPickItem[],
      activeId: opts.activeId,
      onActive: opts.onActive as QuickPickSession['onActive'],
      resolve: (item) => {
        setSession(null);
        resolve(item as QuickPickItem<T> | undefined);
      },
    });
  });
}

export function closePalette(): void {
  session()?.resolve(undefined);
}

// Most recently used commands first (in-memory for now).
const recent: string[] = [];

export async function showCommandPalette(): Promise<void> {
  const commands = commandList();
  const order = new Map(recent.map((id, i) => [id, i]));
  const items: QuickPickItem<string>[] = commands
    .map((c) => {
      const key = keyFor(c.id);
      return {
        id: c.id,
        label: c.title,
        prefix: c.category,
        description: c.description,
        keybinding: key ? formatKey(key) : undefined,
        value: c.id,
      };
    })
    .sort((a, b) => {
      const ra = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || `${a.prefix}: ${a.label}`.localeCompare(`${b.prefix}: ${b.label}`);
    });
  const picked = await showQuickPick(items, { placeholder: 'Type a command' });
  if (!picked) return;
  const i = recent.indexOf(picked.value);
  if (i >= 0) recent.splice(i, 1);
  recent.unshift(picked.value);
  recent.length = Math.min(recent.length, 20);
  await run(picked.value);
}
