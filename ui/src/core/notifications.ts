import type { Notification, Severity } from '@opcode/api';
import { createStore } from 'solid-js/store';

export interface Toast {
  id: number;
  message: string;
  detail?: string;
  severity: Severity;
  source?: string;
}

const MAX_VISIBLE = 4;
const TIMEOUTS: Record<Severity, number> = { info: 5000, success: 4000, warning: 8000, error: 12000 };
let nextId = 1;

const [toasts, setToasts] = createStore<Toast[]>([]);

export { toasts };

export function dismiss(id: number): void {
  setToasts((list) => list.filter((t) => t.id !== id));
}

export function notify(n: Notification & { source?: string }): number {
  const id = nextId++;
  const severity = n.severity ?? 'info';
  setToasts((list) =>
    [...list, { id, message: n.message, detail: n.detail, severity, source: n.source }].slice(-MAX_VISIBLE),
  );
  setTimeout(() => dismiss(id), TIMEOUTS[severity]);
  return id;
}

export function clearAll(): void {
  setToasts([]);
}
