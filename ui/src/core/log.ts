/** Output channels shown in the Output panel. */
import { createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';

export type Level = 'info' | 'warn' | 'error';

export interface LogLine {
  seq: number;
  time: number;
  level: Level;
  message: string;
}

const MAX_LINES = 2000;
let seq = 0;

const [channels, setChannels] = createStore<Record<string, LogLine[]>>({ Opcode: [] });
const [activeChannel, setActiveChannel] = createSignal('Opcode');

export { activeChannel, channels, setActiveChannel };

export function append(channel: string, level: Level, message: string): void {
  setChannels(
    produce((c) => {
      const list = (c[channel] ??= []);
      list.push({ seq: seq++, time: Date.now(), level, message });
      if (list.length > MAX_LINES) list.splice(0, list.length - MAX_LINES);
    }),
  );
  if (level === 'error') console.error(`[${channel}] ${message}`);
}

export function clearChannel(channel: string): void {
  setChannels(channel, []);
}

export const log = {
  info: (m: string) => append('Opcode', 'info', m),
  warn: (m: string) => append('Opcode', 'warn', m),
  error: (m: string) => append('Opcode', 'error', m),
};
