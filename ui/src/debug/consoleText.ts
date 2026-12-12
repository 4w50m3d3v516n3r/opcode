/**
 * The Debug Console's text. The program's output arrives as it was written,
 * in pieces that end anywhere, and its control characters work as in a
 * console window: `\r` goes back to the start of the line and `\b` one
 * character back, and what follows overwrites the line from there.
 */
export interface ConsoleLine {
  text: string;
  category: 'stdout' | 'stderr' | 'console' | 'input' | 'error' | 'info';
}

/** A longer line is wrapped, so that adding to it stays cheap. */
const MAX_LINE = 4096;

export class ConsoleText {
  /** The program's unfinished line, and where in it the program writes next. */
  private open: { index: number; column: number } | null = null;

  constructor(private readonly maxLines = 5000) {}

  /** The program's output. `lines` is changed in place. */
  program(lines: ConsoleLine[], text: string): void {
    for (const part of text.match(/[\b\r\n]|[^\b\r\n]+/g) ?? []) {
      if (!this.open) {
        this.endLast(lines);
        this.open = { index: lines.push({ text: '', category: 'stdout' }) - 1, column: 0 };
      }
      const at = this.open;
      const line = lines[at.index] as ConsoleLine;
      if (part === '\n') {
        if (!line.text.endsWith('\n')) line.text += '\n';
        this.open = null;
      } else if (part === '\r') at.column = 0;
      else if (part === '\b') at.column = Math.max(0, at.column - 1);
      else {
        // With a message below it, the line has its newline already.
        const end = line.text.endsWith('\n') ? '\n' : '';
        const old = end ? line.text.slice(0, -1) : line.text;
        line.text = old.slice(0, at.column) + part + old.slice(at.column + part.length) + end;
        at.column += part.length;
        if (line.text.length > MAX_LINE) {
          if (!end) line.text += '\n';
          this.open = null;
        }
      }
    }
    this.trim(lines);
  }

  /**
   * A message of the IDE or of GDB, on a line of its own. It may come in the
   * middle of the program's line (a thread ended, a breakpoint was set): the
   * program continues that line above it, so that its text stays whole.
   */
  message(lines: ConsoleLine[], text: string, category: ConsoleLine['category']): void {
    this.endLast(lines);
    lines.push({ text, category });
    this.trim(lines);
  }

  /** The console was cleared. */
  reset(): void {
    this.open = null;
  }

  private endLast(lines: ConsoleLine[]): void {
    const last = lines[lines.length - 1];
    if (last && !last.text.endsWith('\n')) last.text += '\n';
  }

  private trim(lines: ConsoleLine[]): void {
    const extra = lines.length - this.maxLines;
    if (extra <= 0) return;
    lines.splice(0, extra);
    if (this.open) {
      this.open.index -= extra;
      if (this.open.index < 0) this.open = null;
    }
  }
}
