/** Quick pick state (pick lists and input boxes). One session at a time. */
import { createSignal } from 'solid-js';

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
