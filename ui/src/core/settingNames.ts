/** How a setting's key reads in the Settings panel: `editor.fontSize` is "Editor: Font Size". */
export function titleOf(key: string): string {
  const last = key.split('.').pop() ?? key;
  return last.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

export function sectionOf(key: string): string {
  const first = key.split('.')[0] ?? key;
  return first.charAt(0).toUpperCase() + first.slice(1);
}
