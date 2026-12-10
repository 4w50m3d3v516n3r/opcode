// Routes search events to the search they belong to. search_start begins
// searching before it returns the search's id, so a quick search can send
// results (and even its end) before the panel knows that id: those events
// are kept and handed over when it does. Ids only grow; events of older
// searches are dropped.

export interface SearchSink<F, S> {
  result(file: F): void;
  done(summary: S | undefined, error: string | undefined): void;
}

interface Pending<F, S> {
  files: F[];
  done?: { summary: S | undefined; error: string | undefined };
}

export class SearchEvents<F, S> {
  private current = 0;
  private readonly pending = new Map<number, Pending<F, S>>();

  constructor(private readonly sink: SearchSink<F, S>) {}

  private bucket(id: number): Pending<F, S> {
    let p = this.pending.get(id);
    if (!p) {
      p = { files: [] };
      this.pending.set(id, p);
    }
    return p;
  }

  result(id: number, file: F): void {
    if (id === this.current) this.sink.result(file);
    else if (id > this.current) this.bucket(id).files.push(file);
  }

  done(id: number, summary: S | undefined, error: string | undefined): void {
    if (id === this.current) this.sink.done(summary, error);
    else if (id > this.current) this.bucket(id).done = { summary, error };
  }

  /** A new search is about to start: nothing older matters any more. */
  reset(): void {
    this.current = 0;
    this.pending.clear();
  }

  /** The search now running is `id` (0: none); replays what it already sent. */
  follow(id: number): void {
    this.current = id;
    const p = this.pending.get(id);
    this.pending.clear();
    if (!p) return;
    for (const f of p.files) this.sink.result(f);
    if (p.done) this.sink.done(p.done.summary, p.done.error);
  }

  get id(): number {
    return this.current;
  }
}
