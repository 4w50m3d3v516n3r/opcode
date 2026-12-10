// Terminal events that arrive before their session is known. The app starts
// the process inside terminal_spawn and sends its output as events at once;
// a program that prints and exits quickly can do both before the spawn call
// returns its id to the UI. Those events are kept here and replayed.

/** What a session missed before it was registered. */
export interface Early {
  data: string[];
  /** Set when the process already exited: its exit code (null: unknown). */
  exit?: number | null;
}

/** Ids kept at most; older ones are dropped (an id nobody claims). */
const MAX_IDS = 32;
/** Characters kept per id at most; the rest of a flood is dropped. */
const MAX_CHARS = 1_000_000;

export class EarlyEvents {
  private readonly pending = new Map<number, Early & { chars: number }>();

  private entry(id: number): Early & { chars: number } {
    let e = this.pending.get(id);
    if (!e) {
      e = { data: [], chars: 0 };
      this.pending.set(id, e);
      if (this.pending.size > MAX_IDS) {
        const oldest = this.pending.keys().next().value;
        if (oldest !== undefined) this.pending.delete(oldest);
      }
    }
    return e;
  }

  data(id: number, text: string): void {
    const e = this.entry(id);
    if (e.chars + text.length > MAX_CHARS) return;
    e.data.push(text);
    e.chars += text.length;
  }

  exit(id: number, code: number | null): void {
    this.entry(id).exit = code;
  }

  /** What `id` missed, once; undefined when nothing arrived early. */
  take(id: number): Early | undefined {
    const e = this.pending.get(id);
    if (!e) return undefined;
    this.pending.delete(id);
    return e.exit === undefined ? { data: e.data } : { data: e.data, exit: e.exit };
  }
}
