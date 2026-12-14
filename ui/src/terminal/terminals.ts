/**
 * Terminal sessions (ConPTY in the core, xterm.js here). Sessions live
 * outside any component, so hiding or moving the panel never kills a shell.
 */

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { tr } from '../i18n/i18n.ts';
import '@xterm/xterm/css/xterm.css';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { currentTokens } from '../core/theme.ts';
import { EarlyEvents } from './early.ts';

export interface Session {
  id: number;
  title: string;
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  exited: boolean;
}

const sessions = new Map<number, Session>();
/** Output and exits that arrive before terminal_spawn returns their id. */
const early = new EarlyEvents();
const [list, setList] = createSignal<Session[]>([]);
const [active, setActive] = createSignal<number | null>(null);

export { active as activeTerminal, list as terminalSessions, setActive as setActiveTerminal };

let listening = false;

function theme(t: Record<string, string>) {
  return {
    background: t['surface.1'],
    foreground: t['text.primary'],
    cursor: t['accent.base'],
    cursorAccent: t['surface.1'],
    selectionBackground: t['surface.selected'],
    black: t['surface.3'],
    red: t['diag.error'],
    green: t['diag.success'],
    yellow: t['diag.warning'],
    blue: t['diag.info'],
    magenta: t['syntax.keyword'],
    cyan: t['syntax.type'],
    white: t['text.secondary'],
    brightBlack: t['text.muted'],
    brightRed: t['diag.error'],
    brightGreen: t['diag.success'],
    brightYellow: t['accent.text'],
    brightBlue: t['syntax.function'],
    brightMagenta: t['syntax.macro'],
    brightCyan: t['syntax.type'],
    brightWhite: t['text.primary'],
  };
}

async function listen(): Promise<void> {
  if (listening) return;
  listening = true;
  await ipc.onTerminalData((id, data) => {
    const s = sessions.get(id);
    if (s) s.term.write(data);
    else early.data(id, data);
  });
  await ipc.onTerminalExit((id, code) => {
    const s = sessions.get(id);
    if (s) markExited(s, code);
    else early.exit(id, code);
  });
  createRoot(() => {
    createEffect(() => {
      const t = theme(currentTokens());
      const font = settings.get<string>('editor.fontFamily');
      const size = settings.get<number>('editor.fontSize');
      for (const s of sessions.values()) {
        s.term.options.theme = t;
        s.term.options.fontFamily = font;
        s.term.options.fontSize = size;
      }
    });
  });
}

function markExited(s: Session, code: number | null): void {
  s.exited = true;
  s.term.write(
    `\r\n\x1b[2m[${code === null ? tr('process exited') : tr('process exited with code {0}', code)}]\x1b[0m\r\n`,
  );
  setList([...sessions.values()]);
}

export interface TerminalOptions {
  /** A login shell in the validated MSYS2 environment instead of the user's shell. */
  msys2?: boolean;
  /** The shell's folder (default: the open folder). */
  cwd?: string;
  /** Start this program instead of a shell (Run), with the toolchain environment. */
  program?: { path: string; args: string[]; cwd: string; env: Record<string, string>; title: string };
}

export async function createTerminal(opts: TerminalOptions = {}): Promise<Session | undefined> {
  await listen();
  const element = document.createElement('div');
  element.className = 'terminal-host';
  const term = new Terminal({
    theme: theme(currentTokens()),
    fontFamily: settings.get<string>('editor.fontFamily'),
    fontSize: settings.get<number>('editor.fontSize'),
    cursorBlink: true,
    allowProposedApi: false,
    scrollback: 10_000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(element);
  const shell = settings.get<string>('terminal.shell')?.trim() || undefined;
  let id: number;
  try {
    const size = { cols: Math.max(term.cols, 20), rows: Math.max(term.rows, 5) };
    const p = opts.program;
    id = await ipc.terminalSpawn(
      p
        ? { ...size, shell: p.path, args: p.args, cwd: p.cwd, env: p.env, toolchainEnv: true }
        : { ...size, shell, cwd: opts.cwd, msys2: !!opts.msys2 },
    );
  } catch (e) {
    term.dispose();
    notify({ message: tr('Could not start a terminal'), detail: String(e), severity: 'error' });
    return undefined;
  }
  term.onData((d) => void ipc.terminalWrite(id, d).catch(() => {}));
  term.onResize(({ cols, rows }) => void ipc.terminalResize(id, cols, rows).catch(() => {}));
  const title = opts.program?.title ?? (opts.msys2 ? 'MSYS2' : (shell?.split(/[\\/]/).pop() ?? 'PowerShell'));
  const s: Session = { id, title, term, fit, element, exited: false };
  sessions.set(id, s);
  setList([...sessions.values()]);
  // A quick program may have printed, or even exited, before its id came back.
  const missed = early.take(id);
  for (const d of missed?.data ?? []) term.write(d);
  if (missed && missed.exit !== undefined) markExited(s, missed.exit);
  setActive(id);
  return s;
}

/** Everything but the line with the prompt. */
export function clearTerminal(): void {
  getSession(active())?.term.clear();
}

export function killTerminal(id: number): void {
  const s = sessions.get(id);
  if (!s) return;
  void ipc.terminalKill(id).catch(() => {});
  s.term.dispose();
  s.element.remove();
  sessions.delete(id);
  setList([...sessions.values()]);
  if (active() === id) setActive(list()[0]?.id ?? null);
}

export function getSession(id: number | null): Session | undefined {
  return id === null ? undefined : sessions.get(id);
}
