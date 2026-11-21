/**
 * Unified long-running task API (spec section 3): installs, builds, indexing.
 * Tasks show in the status bar's task area with progress and can be cancelled.
 */
import { createStore, produce } from 'solid-js/store';

export interface Task {
  id: number;
  title: string;
  message?: string;
  /** 0–100, or undefined for indeterminate. */
  percent?: number;
  cancellable: boolean;
  state: 'running' | 'done' | 'failed' | 'cancelled';
}

export interface TaskHandle {
  readonly id: number;
  update(patch: { message?: string; percent?: number }): void;
  finish(state: 'done' | 'failed' | 'cancelled', message?: string): void;
}

const [tasks, setTasks] = createStore<Task[]>([]);

export { tasks };

const cancelHandlers = new Map<number, () => void>();
let nextId = 1;

export function startTask(opts: { title: string; message?: string; onCancel?: () => void }): TaskHandle {
  const id = nextId++;
  if (opts.onCancel) cancelHandlers.set(id, opts.onCancel);
  setTasks(
    produce((t) =>
      t.push({ id, title: opts.title, message: opts.message, cancellable: !!opts.onCancel, state: 'running' }),
    ),
  );
  const patch = (p: Partial<Task>) => setTasks((t) => t.id === id, p);
  return {
    id,
    update: (p) => patch(p),
    finish: (state, message) => {
      cancelHandlers.delete(id);
      patch({ state, message, cancellable: false, percent: state === 'done' ? 100 : undefined });
      // Finished tasks linger briefly so the user sees the outcome.
      setTimeout(() => setTasks((t) => t.filter((x) => x.id !== id)), state === 'done' ? 4000 : 10000);
    },
  };
}

export function cancelTask(id: number): void {
  cancelHandlers.get(id)?.();
}

export function runningTasks(): Task[] {
  return tasks.filter((t) => t.state === 'running');
}
