# ADR-020: The refactoring corpus — pinned real projects, random renames, build and tests

Status: Accepted (R1: renames)

## Context

Spec §9 asks for a real-world corpus: "a pinned set of open-source C and C++
projects (small to large, with heavy macro and template use among them)"; a
CI job applies randomized safe refactorings, builds the projects and runs
their tests, and every failure becomes a golden test. R1's acceptance is
"rename over the corpus passes build + tests". The golden cases (§9) are
small and written for one behaviour each; the corpus finds what nobody
thought to write a case for.

## Decision

**The projects** (`tests/refactor/corpus/corpus.json`), each a GitHub release
archive pinned by its SHA-256:

| Project       | Language | Why                                                         |
| ------------- | -------- | ----------------------------------------------------------- |
| cJSON 1.7.18  | C        | Small, one translation unit, a fast first check             |
| zlib 1.3.1    | C        | Macro-heavy, K&R-era style, `#ifdef` configurations         |
| tinyxml2 10.0 | C++      | Small C++: classes, members, overloads                      |
| pugixml 1.14  | C++      | Macros around C++ (`PUGI__FN`, `PUGI__NS_BEGIN`), templates |
| fmt 11.0.2    | C++      | Template-heavy, a large test suite (GoogleTest)             |

All five build with CMake and MSYS2's GCC on Windows (the toolchain the app
ships with, ADR-009), have CTest suites, and are permissively licensed (MIT,
zlib). Their archives are downloaded at test time and cached under
`target/corpus/archives`; they are not committed.

**The runner** is a Cargo test (`core/opcode-refactor/tests/corpus`) that
runs only with `OPCODE_CORPUS=1`. Per project it extracts a fresh tree
(with MSYS2's `tar`: Windows' own turns UTF-8 file names into the ANSI code
page, and pugixml's tests open a file with a Cyrillic name), configures it (Ninja, Debug, a compile database) and builds and tests it as
the baseline: a baseline that fails is a failure of the corpus, not of the
engine. Then it renames: an identifier of the project's own files (`pick`;
no comments, strings, preprocessor lines, keywords, macros or reserved
names) is chosen with a seeded generator, the real engine plans the rename
to `<name>_rn<k>` over the files that mention it, and a plan the app would
apply at once (Safe, nothing optional, no blockers) is applied through the
plan session. Anything else counts as skipped: the corpus tests what the app
does without asking. After every rename the project is built and its tests
run; the renames accumulate. A rename that breaks the build or a test is a
failure: it is written to `target/corpus/failures/<project>-<seed>-<n>.json`
(the symbol, its place, the files changed and the output) and undone.

**The seed** is the day (UTC), so each night tries other names, and is
printed; `OPCODE_CORPUS_SEED` repeats a run. `OPCODE_CORPUS_PROJECT` and
`OPCODE_CORPUS_RENAMES` (default 5) narrow it.

**CI**: a separate workflow (`corpus.yml`), nightly and on demand, not on
every push: building fmt's tests alone takes minutes. The failure records
are uploaded as an artifact.

**From failure to golden case**: a failure is reduced by hand to the
smallest input that shows it, added under `tests/refactor/golden/` (an
`engine-*` case that fails before the fix), then fixed. The corpus run that
found it is repeated with its seed to confirm.

## Consequences

- Only renames, so far. Extract function and the modernizations of R2 join
  when they exist; the runner picks a refactoring per step the same way.
- The analysis runs in one configuration (the project's Debug build);
  `#ifdef` branches of other configurations are covered by the golden
  cases, not by the corpus.
- Network access is needed for the first run (then the cache), and the
  archives' hashes guard against a changed release.
- Running a project's tests runs its code: the archives are pinned
  releases of well-known projects, checked by hash, built and run in the
  CI's throwaway machines and, locally, only when `OPCODE_CORPUS=1` asks for
  it.

## R2: extract function and change signature

Each attempt now picks a kind (`OPCODE_CORPUS_KINDS`, default
`rename,extract,signature`; `OPCODE_CORPUS_RENAMES` counts all kinds):

- **extract**: one to three lines in a row at one indent, each a whole
  statement ending in `;` (no `return`, `break`, declarations of types,
  comments or unbalanced brackets) become `corpus_fn<k>` through
  `extract/function`; the engine refuses what it cannot extract (for now,
  code that uses `this`), which counts as skipped.
- **signature**: an identifier followed by `(` is described with
  `signature/describe`; unless variadic, an `int corpus_p<k>` is added at
  the end, defaulted to `0` in C++ and passed as a literal `0` at every
  call in C, through `signature/plan` over the files that mention it.

A failure record names the kind and what was done. First runs (seed
20431): cJSON 5 extracts and 3 signatures, tinyxml2 3 extracts and 5
signatures (one of a virtual function), all building and passing their
tests.
