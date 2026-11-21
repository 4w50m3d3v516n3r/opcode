/**
 * Fuzzy matcher for the command palette. Finds the best-scoring alignment of
 * the query's characters (in order) inside the text, rewarding word starts and
 * consecutive runs. Small DP: palette entries are short, so O(q·t²) is fine.
 */

export interface FuzzyMatch {
  score: number;
  /** Indices in `text` that matched, ascending. */
  positions: number[];
}

const SEPARATORS = new Set([' ', '.', ':', '-', '_', '/', '(', '[']);

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1] as string;
  const cur = text[i] as string;
  if (SEPARATORS.has(prev)) return true;
  // camelCase boundary
  return prev === prev.toLowerCase() && cur !== cur.toLowerCase();
}

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (q.length === 0) return { score: 0, positions: [] };
  const t = text.toLowerCase();
  const n = t.length;
  const m = q.length;
  if (m > n) return null;
  // Cheap subsequence check first: most candidates fail here (quick open over 50k files).
  for (let i = 0, j = 0; ; j++) {
    if (i === m) break;
    if (j === n) return null;
    if (t[j] === q[i]) i++;
  }

  const NEG = Number.NEGATIVE_INFINITY;
  // score[i][j]: best score with q[i] matched at t[j]
  const score: number[][] = [];
  const back: number[][] = [];
  for (let i = 0; i < m; i++) {
    const row = new Array<number>(n).fill(NEG);
    const brow = new Array<number>(n).fill(-1);
    const qc = q[i];
    for (let j = i; j < n; j++) {
      if (t[j] !== qc) continue;
      const base = 1 + (isWordStart(text, j) ? 8 : 0) + (j === 0 ? 3 : 0);
      if (i === 0) {
        row[j] = base - Math.min(j, 10) * 0.1;
        continue;
      }
      const prev = score[i - 1] as number[];
      let best = NEG;
      let bestK = -1;
      for (let k = i - 1; k < j; k++) {
        const p = prev[k] as number;
        if (p === NEG) continue;
        const gap = j - k - 1;
        const s = p + base + (gap === 0 ? 6 : -Math.min(gap, 4) * 0.5);
        if (s > best) {
          best = s;
          bestK = k;
        }
      }
      row[j] = best;
      brow[j] = bestK;
    }
    score.push(row);
    back.push(brow);
  }

  const last = score[m - 1] as number[];
  let end = -1;
  let total = NEG;
  for (let j = 0; j < n; j++) {
    if ((last[j] as number) > total) {
      total = last[j] as number;
      end = j;
    }
  }
  if (end < 0) return null;

  const positions = new Array<number>(m);
  let j = end;
  for (let i = m - 1; i >= 0; i--) {
    positions[i] = j;
    j = (back[i] as number[])[j] as number;
  }
  // Prefer shorter texts when scores tie.
  return { score: total - n * 0.01, positions };
}

/** Rank items by fuzzy score; stable for equal scores. Empty query keeps order. */
export function fuzzyFilter<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
): { item: T; match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch; index: number }[] = [];
  items.forEach((item, index) => {
    const match = fuzzyMatch(query, text(item));
    if (match) out.push({ item, match, index });
  });
  if (query.trim()) out.sort((a, b) => b.match.score - a.match.score || a.index - b.index);
  return out;
}
