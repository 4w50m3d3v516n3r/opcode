# ADR-006: Workspace search in-process with ripgrep's crates

Status: Accepted (M1)

## Context

The spec suggests a ripgrep sidecar for global search. Shipping `rg.exe` adds
a binary to sign and update, a process per search, and output parsing.

## Decision

Use ripgrep's own libraries in the Rust core: `ignore` (parallel walk,
.gitignore/.ignore handling, glob overrides) and `grep-searcher`/`grep-regex`
(the same search engine `rg` uses), both MIT/Unlicense. Results stream to the
UI as one event per file. A new search cancels the previous one, and results
stop at 20,000 matches (the UI says "limit reached").

## Consequences

- Same speed and semantics as `rg` (gitignore, binary detection, smart
  literal/regex), with no extra process or binary.
- Search shares the core's process. A pathological regex is bounded by the
  regex engine's guarantees (no backtracking blow-ups in Rust's `regex`).
- Quick open uses the same `ignore` walker (`fs_walk`).
