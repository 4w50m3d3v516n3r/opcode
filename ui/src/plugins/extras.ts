/**
 * Plugin UI that lives outside panels: status bar items, and the message
 * routing between webview panels (sandboxed iframes) and plugin workers.
 */
import type { StatusBarItemOptions, ThemeInfo } from '@opcode/api';
import { createStore } from 'solid-js/store';
import { currentTheme, currentTokens } from '../core/theme.ts';

export interface PluginStatusItem extends StatusBarItemOptions {
  plugin: string;
}

const [statusItems, setStatusItems] = createStore<PluginStatusItem[]>([]);

export { statusItems };

export function setStatusItem(plugin: string, item: StatusBarItemOptions & { remove?: boolean }): void {
  const { remove, ...rest } = item;
  setStatusItems((list) => {
    const others = list.filter((i) => !(i.plugin === plugin && i.id === item.id));
    return remove ? others : [...others, { ...rest, plugin }];
  });
}

export function clearStatusItems(plugin: string): void {
  setStatusItems((list) => list.filter((i) => i.plugin !== plugin));
}

export function themeInfo(): ThemeInfo {
  const t = currentTheme();
  return { id: t?.id ?? '', kind: t?.kind ?? 'dark', colors: { ...currentTokens() } };
}

// ---- webviews ----

interface Frame {
  plugin: string;
  panel: string;
  win: Window | null;
  loaded: boolean;
  queue: unknown[];
}

/** Keyed by `<plugin>:<panel>`. */
const frames = new Map<string, Frame>();
let onMessageFromWebview: ((plugin: string, panel: string, message: unknown) => void) | null = null;

export function setWebviewMessageHandler(h: (plugin: string, panel: string, message: unknown) => void): void {
  onMessageFromWebview = h;
}

function frame(plugin: string, panel: string): Frame {
  const key = `${plugin}:${panel}`;
  let f = frames.get(key);
  if (!f) {
    f = { plugin, panel, win: null, loaded: false, queue: [] };
    frames.set(key, f);
  }
  return f;
}

export function webviewAttached(plugin: string, panel: string, win: Window | null): void {
  const f = frame(plugin, panel);
  f.win = win;
  f.loaded = false;
}

export function webviewLoaded(plugin: string, panel: string): void {
  const f = frame(plugin, panel);
  f.loaded = true;
  f.win?.postMessage({ type: 'opcode:theme', ...themeInfo() }, '*');
  for (const m of f.queue.splice(0)) f.win?.postMessage(m, '*');
}

export function webviewDetached(plugin: string, panel: string): void {
  const f = frame(plugin, panel);
  f.win = null;
  f.loaded = false;
}

/** Send to a webview; queued until its page has loaded. */
export function postToWebview(plugin: string, panel: string, message: unknown): void {
  const f = frame(plugin, panel);
  if (f.win && f.loaded) f.win.postMessage(message, '*');
  else {
    f.queue.push(message);
    if (f.queue.length > 200) f.queue.shift();
  }
}

export function broadcastThemeToWebviews(): void {
  const t = themeInfo();
  for (const f of frames.values()) if (f.loaded) f.win?.postMessage({ type: 'opcode:theme', ...t }, '*');
}

export function forgetWebviews(plugin: string): void {
  for (const [k, f] of frames) if (f.plugin === plugin) frames.delete(k);
}

window.addEventListener('message', (e) => {
  // Only our iframes: identify the sender by its window, never by the data.
  // The page may post before its load event, so look the iframe up in the DOM.
  for (const el of document.querySelectorAll<HTMLIFrameElement>('iframe[data-webview]')) {
    if (!e.source || el.contentWindow !== e.source) continue;
    const [plugin, panel] = (el.dataset.webview ?? '').split(':');
    if (plugin && panel) {
      const f = frame(plugin, panel);
      f.win = el.contentWindow;
      onMessageFromWebview?.(plugin, panel, e.data);
    }
    return;
  }
});
