import { describe, expect, it } from 'vitest';
import { EarlyEvents } from './early.ts';

describe('EarlyEvents', () => {
  it('keeps the output and the exit of a session not registered yet', () => {
    const e = new EarlyEvents();
    e.data(3, 'Hello');
    e.data(3, ' world\r\n');
    e.exit(3, 0);
    expect(e.take(3)).toEqual({ data: ['Hello', ' world\r\n'], exit: 0 });
  });

  it('gives each id its events once, and nothing for other ids', () => {
    const e = new EarlyEvents();
    e.data(1, 'a');
    expect(e.take(2)).toBeUndefined();
    expect(e.take(1)).toEqual({ data: ['a'] });
    expect(e.take(1)).toBeUndefined();
  });

  it('keeps an unknown exit code apart from no exit', () => {
    const e = new EarlyEvents();
    e.exit(4, null);
    expect(e.take(4)).toEqual({ data: [], exit: null });
  });

  it('forgets the oldest ids nobody claims', () => {
    const e = new EarlyEvents();
    for (let id = 1; id <= 40; id++) e.data(id, String(id));
    expect(e.take(1)).toBeUndefined();
    expect(e.take(40)).toEqual({ data: ['40'] });
  });

  it('stops keeping output past its limit', () => {
    const e = new EarlyEvents();
    e.data(1, 'x'.repeat(999_999));
    e.data(1, 'yy');
    e.data(1, 'z');
    expect(e.take(1)?.data.map((d) => d.length)).toEqual([999_999, 1]);
  });
});
