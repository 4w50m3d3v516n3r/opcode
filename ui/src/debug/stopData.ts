/** Data of the debug views, read from GDB at each stop. */
import { createResource } from 'solid-js';
import { log } from '../core/log.ts';

/** GDB's answer to a request that came while the program runs. */
export const isNotStopped = (e: unknown): boolean => /\bnotStopped\b/.test(String(e));

/**
 * Like `createResource`, but a failed request leaves the view without data
 * instead of with an error. A resource throws its error at everything that
 * reads it, which ended the handling of every later stop. And requests do
 * fail: the user continues before all views have their data.
 */
export function createStopData<S, T>(source: () => S | null, read: (s: S) => Promise<T>): () => T | undefined {
  const [data] = createResource(source, async (s: S) => {
    try {
      return await read(s);
    } catch (e) {
      if (!isNotStopped(e)) log.error(`debug: ${e}`);
      return undefined;
    }
  });
  return data;
}
