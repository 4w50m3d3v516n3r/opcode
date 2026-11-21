/** Diagnostics from all sources (language servers now, builds in M3), per file and owner. */
import { createStore, produce } from 'solid-js/store';

export type ProblemSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface Problem {
  severity: ProblemSeverity;
  message: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  source?: string;
  code?: string;
}

interface FileProblems {
  path: string;
  byOwner: Record<string, Problem[]>;
}

const [problems, setProblems] = createStore<Record<string, FileProblems>>({});

export { problems };

export function setFileProblems(path: string, owner: string, items: Problem[]): void {
  const k = path.toLowerCase();
  setProblems(
    produce((all) => {
      const f = (all[k] ??= { path, byOwner: {} });
      if (items.length) f.byOwner[owner] = items;
      else delete f.byOwner[owner];
      if (Object.keys(f.byOwner).length === 0) delete all[k];
    }),
  );
}

export function clearOwner(owner: string): void {
  setProblems(
    produce((all) => {
      for (const [k, f] of Object.entries(all)) {
        delete f.byOwner[owner];
        if (Object.keys(f.byOwner).length === 0) delete all[k];
      }
    }),
  );
}

export function problemCounts(): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const f of Object.values(problems))
    for (const list of Object.values(f.byOwner))
      for (const p of list) {
        if (p.severity === 'error') errors++;
        else if (p.severity === 'warning') warnings++;
      }
  return { errors, warnings };
}
