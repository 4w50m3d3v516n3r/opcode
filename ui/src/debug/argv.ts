/** Program arguments as typed on a command line, and back. */

/**
 * Split a command line into arguments the way a Windows program sees them:
 * whitespace separates, double quotes group (`"a b"`), `\"` is a literal
 * quote, and backslashes elsewhere stay as typed (`C:\dir\file`).
 */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let any = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '\\' && text[i + 1] === '"') {
      cur += '"';
      any = true;
      i++;
    } else if (c === '"') {
      quoted = !quoted;
      any = true;
    } else if (!quoted && /\s/.test(c)) {
      if (any) out.push(cur);
      cur = '';
      any = false;
    } else {
      cur += c;
      any = true;
    }
  }
  if (any) out.push(cur);
  return out;
}

/** One argument as it would be typed (quoted when it has spaces or quotes). */
export function quoteArg(a: string): string {
  return a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}
