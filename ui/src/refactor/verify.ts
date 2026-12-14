/** Verification after apply (ADR-018): what a build or test run after a
 * refactoring broke, compared with the last run before it. */

import type { BuildSummary, Diagnostic } from '../build/api.ts';
import { tr } from '../i18n/i18n.ts';

const keyOf = (path: string) => path.replace(/\\/g, '/').toLowerCase();
const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;

const problemKey = (d: Diagnostic) => `${keyOf(d.file)}|${d.message}`;

/** What failed after the refactoring and not in `before` (the last build
 * before it). */
export function newFailures(before: BuildSummary | null, after: BuildSummary, tests: boolean): string[] {
  const old = new Set((before?.problems ?? []).filter((p) => p.severity === 'error').map(problemKey));
  const out = after.problems
    .filter((p) => p.severity === 'error' && !old.has(problemKey(p)))
    .map((p) => `${basename(p.file)}:${p.line}: ${p.message}`);
  const failedTests = after.tests?.failed ?? [];
  if (tests) {
    const oldTests = new Set(before?.tests?.failed ?? []);
    for (const t of failedTests) if (!oldTests.has(t)) out.push(tr('Test failed: {0}', t));
  }
  const testsOnly = failedTests.length > 0;
  if (!after.ok && out.length === 0 && !testsOnly && (before?.ok ?? true)) {
    out.push(tr('The build failed: see the Build log.'));
  }
  return out;
}
