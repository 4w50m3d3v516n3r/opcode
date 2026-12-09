import { describe, expect, it } from 'vitest';
import type { BuildSummary, Diagnostic } from '../build/api.ts';
import { newFailures } from './verify.ts';

const err = (file: string, line: number, message: string): Diagnostic => ({
  file,
  line,
  column: 1,
  severity: 'error',
  message,
  source: 'gcc',
});

function summary(over: Partial<BuildSummary>): BuildSummary {
  return {
    id: 1,
    ok: true,
    cancelled: false,
    durationMs: 1,
    errors: 0,
    warnings: 0,
    problems: [],
    timings: [],
    message: null,
    program: null,
    compileCommandsChanged: false,
    triggerToSpawnMs: null,
    tests: null,
    ...over,
  };
}

describe('newFailures', () => {
  it('a clean build after a clean build has no failures', () => {
    expect(newFailures(summary({}), summary({}), false)).toEqual([]);
  });

  it('reports errors that were not there before, by file and message, not by line', () => {
    const before = summary({ ok: false, problems: [err('C:\\p\\a.cpp', 3, 'old error')] });
    const after = summary({
      ok: false,
      problems: [err('c:/p/a.cpp', 9, 'old error'), err('C:\\p\\b.cpp', 2, "'area' was not declared")],
    });
    expect(newFailures(before, after, false)).toEqual(["b.cpp:2: 'area' was not declared"]);
  });

  it('a failed build without a matched error is a failure unless it failed before too', () => {
    expect(newFailures(summary({}), summary({ ok: false }), false)).toEqual(['The build failed: see the Build log.']);
    expect(newFailures(null, summary({ ok: false }), false)).toEqual(['The build failed: see the Build log.']);
    expect(newFailures(summary({ ok: false }), summary({ ok: false }), false)).toEqual([]);
  });

  it('reports tests that fail now and did not before', () => {
    const before = summary({ tests: { total: 2, failed: ['flaky'] } });
    const after = summary({ ok: false, tests: { total: 2, failed: ['flaky', 'names'] } });
    expect(newFailures(before, after, true)).toEqual(['Test failed: names']);
    expect(newFailures(null, after, true)).toEqual(['Test failed: flaky', 'Test failed: names']);
  });
});
