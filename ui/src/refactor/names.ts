// Names the refactorings suggest.

const KEYWORDS = new Set(
  (
    'alignas alignof and asm auto bool break case catch char class const constexpr continue decltype default delete ' +
    'do double else enum explicit export extern false float for friend goto if inline int long mutable namespace new ' +
    'noexcept not nullptr operator or private protected public register return short signed sizeof static struct ' +
    'switch template this throw true try typedef typeid typename union unsigned using virtual void volatile while'
  ).split(' '),
);

/** A name for a variable holding `expression`: the last name of a call or
 * member chain (`getTotal()` → `total`, `v.size()` → `size`,
 * `cfg->isEnabled()` → `enabled`), else `value`. */
export function suggestVariableName(expression: string): string {
  let e = expression.trim();
  // Drop call arguments and subscripts, innermost first.
  for (let prev = ''; prev !== e; ) {
    prev = e;
    e = e.replace(/\([^()]*\)|\[[^[\]]*\]/g, '');
  }
  const chain = /^[A-Za-z_]\w*(?:\s*(?:\.|->|::)\s*[A-Za-z_]\w*)*$/;
  if (!chain.test(e) || /^[A-Za-z_]\w*$/.test(expression.trim())) return 'value';
  let name = /([A-Za-z_]\w*)$/.exec(e)?.[1] ?? '';
  const prefixed = /^(?:get|is|has|make|compute|calc)_?([A-Za-z]\w*)$/.exec(name);
  if (prefixed?.[1] && (name.includes('_') || /^[A-Z]/.test(prefixed[1]))) name = prefixed[1];
  name = name.charAt(0).toLowerCase() + name.slice(1);
  return name && !KEYWORDS.has(name) ? name : 'value';
}
