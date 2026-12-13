/** Data of the debug views, read from GDB at each stop. */
import { createResource, untrack } from 'solid-js';
import { log } from '../core/log.ts';
import { currentStop } from './session.ts';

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
    const stop = untrack(currentStop);
    try {
      return await read(s);
    } catch (e) {
      // About a stop that is over: what it asked for is gone, which is fine.
      if (!isNotStopped(e) && stop === untrack(currentStop)) log.error(`debug: ${e}`);
      return undefined;
    }
  });
  return data;
}
