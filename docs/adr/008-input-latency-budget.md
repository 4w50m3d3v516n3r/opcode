# ADR-008: Measuring the keystroke → paint budget

Status: Accepted (M1)

## Context

The spec's budget is "keystroke → paint < 16 ms p99". At M1 we measured it
with the browser's Event Timing API, which reports input → next _presented_
frame using real (trusted) key events from WebDriver:

| Target (same app, same run)       | Keydowns over 16 ms | Median duration |
| --------------------------------- | ------------------- | --------------- |
| Monaco editor                     | 40/40               | 24 ms           |
| plain `<input>` (command palette) | 40/40               | 24 ms           |

In the same run the keydown handler took 0.1 ms and input delay was 0.2 ms.
The 24 ms is the platform pipeline: wait for the next frame (0–16.7 ms), paint,
then DWM composition and presentation on the following vsync. Every element in
WebView2 pays it, and native Windows apps pay at least the composition frame.
Read literally, the budget cannot be met by any WebView2 application.

## Decision

Replace the literal budget with two budgets the editor controls, and keep
reporting the platform number next to its baseline:

1. **Frames to visible:** ≥ 99% of keystrokes appear in the very next frame
   after the keydown, so the editor never adds a frame.
2. **Editor work per frame:** p99 of render work (frame start → editor DOM
   updated) < 8 ms, half a frame of headroom.
3. **Presentation latency** (Event Timing): reported for the editor and for a
   plain `<input>`. A regression is the editor's median exceeding the baseline
   by more than one 8 ms bucket.

Keystrokes are sent with 40 ms gaps (a fast typist). Back-to-back synthetic
events measure queueing, not latency.

## Consequences

- The E2E latency test asserts (1) and (2) and prints (3).
- If a future WebView2 exposes lower-latency presentation (e.g. delegated ink
  or low-latency swap chains), we revisit (3).
- The same reasoning will apply to the M7 perf audit of other interactions.
