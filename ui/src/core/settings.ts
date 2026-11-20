/** Client view of the core's settings service. The core validates and persists. */
import type { SettingSchema } from '@opcode/api';
import { createStore, reconcile } from 'solid-js/store';
import { ipc, type SettingsPayload } from './ipc.ts';

const [state, setState] = createStore<{
  values: Record<string, unknown>;
  schema: Record<string, SettingSchema>;
  diagnostics: SettingsPayload['diagnostics'];
}>({ values: {}, schema: {}, diagnostics: [] });

type Listener = (keys: string[]) => void;
const listeners = new Set<Listener>();

export const settings = {
  get state() {
    return state;
  },
  get<T>(key: string): T {
    return state.values[key] as T;
  },
  async set(key: string, value: unknown): Promise<void> {
    await ipc.settingsSet(key, value);
  },
  load(p: SettingsPayload): void {
    setState('values', reconcile(p.values));
    setState('schema', reconcile(p.schema.properties));
    setState('diagnostics', p.diagnostics);
  },
  applyChanges(changes: Record<string, unknown>): void {
    for (const [k, v] of Object.entries(changes)) setState('values', k, v);
    const keys = Object.keys(changes);
    for (const l of listeners) l(keys);
  },
  onChange(l: Listener): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
