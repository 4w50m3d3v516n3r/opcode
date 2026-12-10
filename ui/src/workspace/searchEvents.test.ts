import { describe, expect, it } from 'vitest';
import { SearchEvents } from './searchEvents.ts';

function recorder() {
  const log: string[] = [];
  const events = new SearchEvents<string, number>({
    result: (f) => log.push(`result ${f}`),
    done: (s, e) => log.push(`done ${s ?? '-'} ${e ?? '-'}`),
  });
  return { log, events };
}

describe('SearchEvents', () => {
  it('replays results and the end of a search that finished before its id came back', () => {
    const { log, events } = recorder();
    events.reset();
    events.result(7, 'a.asm');
    events.result(7, 'b.asm');
    events.done(7, 2, undefined);
    expect(log).toEqual([]);
    events.follow(7);
    expect(log).toEqual(['result a.asm', 'result b.asm', 'done 2 -']);
  });

  it('passes events of the current search straight through', () => {
    const { log, events } = recorder();
    events.follow(3);
    events.result(3, 'x');
    events.done(3, undefined, 'bad regex');
    expect(log).toEqual(['result x', 'done - bad regex']);
  });

  it('drops events of older searches', () => {
    const { log, events } = recorder();
    events.follow(5);
    events.result(4, 'old');
    events.done(4, 1, undefined);
    expect(log).toEqual([]);
  });

  it('forgets what was kept when a new search starts', () => {
    const { log, events } = recorder();
    events.result(2, 'stale');
    events.reset();
    events.follow(2);
    expect(log).toEqual([]);
  });
});
