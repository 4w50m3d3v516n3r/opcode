//! LSP text positions and edits on plain strings.
//!
//! LSP positions count lines from zero and columns in UTF-16 code units
//! (Opcode negotiates `utf-16`). Every conversion to byte offsets happens here.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Position {
    pub line: u32,
    pub character: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Range {
    pub start: Position,
    pub end: Position,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    pub range: Range,
    pub new_text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditError {
    /// A position past the end of the text.
    OutOfRange(Position),
    /// Two edits touch the same text.
    Overlap(Range, Range),
    /// A range whose end is before its start.
    Reversed(Range),
}

impl std::fmt::Display for EditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let p = |p: &Position| format!("{}:{}", p.line + 1, p.character + 1);
        match self {
            Self::OutOfRange(pos) => write!(f, "position {} is past the end of the file", p(pos)),
            Self::Overlap(a, b) => write!(
                f,
                "edits at {}–{} and {}–{} overlap",
                p(&a.start),
                p(&a.end),
                p(&b.start),
                p(&b.end)
            ),
            Self::Reversed(r) => write!(
                f,
                "edit range {}–{} ends before it starts",
                p(&r.start),
                p(&r.end)
            ),
        }
    }
}

/// Byte offsets of the start of every line (after `\n`; `\r\n` counts as
/// part of the line it ends).
fn line_starts(text: &str) -> Vec<usize> {
    let mut v = vec![0];
    v.extend(text.match_indices('\n').map(|(i, _)| i + 1));
    v
}

/// Byte offset of an LSP position. A column past the end of its line clamps
/// to the line end (LSP allows that); a line past the end is an error,
/// except the position just after the last line.
pub fn offset_of(text: &str, starts: &[usize], pos: Position) -> Result<usize, EditError> {
    let line = pos.line as usize;
    if line >= starts.len() {
        // One past the last line: the end of the text.
        return if line == starts.len() && pos.character == 0 {
            Ok(text.len())
        } else {
            Err(EditError::OutOfRange(pos))
        };
    }
    let start = starts[line];
    let end = starts.get(line + 1).map_or(text.len(), |&n| n);
    let line_text = &text[start..end];
    let line_text = line_text.strip_suffix('\n').unwrap_or(line_text);
    let line_text = line_text.strip_suffix('\r').unwrap_or(line_text);
    let mut units = 0u32;
    for (i, ch) in line_text.char_indices() {
        if units >= pos.character {
            return Ok(start + i);
        }
        units += ch.len_utf16() as u32;
    }
    Ok(start + line_text.len())
}

/// Apply edits (in any order; LSP edits of one file never overlap) and return
/// the new text.
pub fn apply_edits(text: &str, edits: &[TextEdit]) -> Result<String, EditError> {
    let starts = line_starts(text);
    let mut spans = Vec::with_capacity(edits.len());
    for e in edits {
        if e.range.end < e.range.start {
            return Err(EditError::Reversed(e.range));
        }
        let a = offset_of(text, &starts, e.range.start)?;
        let b = offset_of(text, &starts, e.range.end)?;
        spans.push((a, b, e));
    }
    // Stable: inserts at the same offset keep their order.
    spans.sort_by_key(|s| (s.0, s.1));
    for w in spans.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        // Two pure inserts at one point are fine; anything else that shares
        // text is not.
        if b.0 < a.1 {
            return Err(EditError::Overlap(a.2.range, b.2.range));
        }
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (a, b, e) in spans {
        out.push_str(&text[at..a]);
        out.push_str(&e.new_text);
        at = b;
    }
    out.push_str(&text[at..]);
    Ok(out)
}

/// The lines (1-based, inclusive) that edits produced in the new text, for
/// formatting only what changed. Adjacent ranges are merged.
pub fn changed_lines(text: &str, edits: &[TextEdit]) -> Result<Vec<(u32, u32)>, EditError> {
    let starts = line_starts(text);
    let mut spans = Vec::with_capacity(edits.len());
    for e in edits {
        let a = offset_of(text, &starts, e.range.start)?;
        let b = offset_of(text, &starts, e.range.end)?;
        spans.push((a, b, e));
    }
    spans.sort_by_key(|s| (s.0, s.1));
    // Walk the new text: track the line delta as edits shift lines.
    let mut ranges: Vec<(u32, u32)> = vec![];
    let mut delta: i64 = 0;
    for (a, b, e) in spans {
        let old_start_line = starts.partition_point(|&s| s <= a) as i64 - 1;
        let removed_lines = text[a..b].matches('\n').count() as i64;
        let added_lines = e.new_text.matches('\n').count() as i64;
        let first = old_start_line + delta + 1; // 1-based
        let last = first + added_lines;
        delta += added_lines - removed_lines;
        let (first, last) = (first.max(1) as u32, last.max(1) as u32);
        match ranges.last_mut() {
            Some(r) if first <= r.1 + 1 => r.1 = r.1.max(last),
            _ => ranges.push((first, last)),
        }
    }
    Ok(ranges)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(l1: u32, c1: u32, l2: u32, c2: u32) -> Range {
        Range {
            start: Position {
                line: l1,
                character: c1,
            },
            end: Position {
                line: l2,
                character: c2,
            },
        }
    }
    fn e(range: Range, t: &str) -> TextEdit {
        TextEdit {
            range,
            new_text: t.into(),
        }
    }

    #[test]
    fn applies_edits_in_any_order() {
        let t = "int a = 1;\nint b = 2;\n";
        let out = apply_edits(t, &[e(r(1, 4, 1, 5), "bb"), e(r(0, 4, 0, 5), "aa")]).unwrap();
        assert_eq!(out, "int aa = 1;\nint bb = 2;\n");
    }

    #[test]
    fn counts_columns_in_utf16() {
        // "ä" is one UTF-16 unit (two UTF-8 bytes), "😀" two units (four bytes).
        let t = "s = \"ä😀x\";\n";
        let out = apply_edits(t, &[e(r(0, 8, 0, 9), "y")]).unwrap();
        assert_eq!(out, "s = \"ä😀y\";\n");
    }

    #[test]
    fn keeps_crlf_and_clamps_past_line_end() {
        let t = "a\r\nb\r\n";
        assert_eq!(
            apply_edits(t, &[e(r(0, 99, 0, 99), "!")]).unwrap(),
            "a!\r\nb\r\n"
        );
        // The position after the last line is the end of the text.
        assert_eq!(
            apply_edits(t, &[e(r(2, 0, 2, 0), "c")]).unwrap(),
            "a\r\nb\r\nc"
        );
    }

    #[test]
    fn rejects_overlaps_and_out_of_range() {
        let t = "abcdef\n";
        assert!(matches!(
            apply_edits(t, &[e(r(0, 1, 0, 4), "x"), e(r(0, 3, 0, 5), "y")]),
            Err(EditError::Overlap(..))
        ));
        assert!(matches!(
            apply_edits(t, &[e(r(5, 0, 5, 1), "x")]),
            Err(EditError::OutOfRange(_))
        ));
        assert!(matches!(
            apply_edits(t, &[e(r(0, 3, 0, 1), "x")]),
            Err(EditError::Reversed(_))
        ));
        // Two inserts at one point are not an overlap; they keep their order.
        assert_eq!(
            apply_edits(t, &[e(r(0, 2, 0, 2), "1"), e(r(0, 2, 0, 2), "2")]).unwrap(),
            "ab12cdef\n"
        );
    }

    #[test]
    fn reports_changed_lines_in_the_new_text() {
        let t = "a\nb\nc\nd\n";
        // Replace line 2 ("b") by three lines, and edit line 4 ("d").
        let edits = [e(r(1, 0, 1, 1), "x\ny\nz"), e(r(3, 0, 3, 1), "D")];
        assert_eq!(changed_lines(t, &edits).unwrap(), vec![(2, 4), (6, 6)]);
    }
}
