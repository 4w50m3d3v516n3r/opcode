# ADR-026: German interface

Status: Accepted

## Context

The interface was English only; German comes second. The texts are in about 80
files: JSX, menus, commands, notifications, the settings schema (Rust) and the
manifests of the bundled plugins. Missing translations must not go unnoticed,
and developers must still find a text they see on the screen.

## Decision

**The English text is the key.** `tr('Open File…')` in the code, one
dictionary per language (`ui/src/i18n/de.ts`). The code stays readable and
searchable, English needs no dictionary, and a text without a translation
shows in English. Values are `{0}`, `{1}`; `trn` picks singular or plural,
`trx` takes JSX values. No library: the two rules German and English need fit
in a few lines.

**The build finds what is missing.** `texts.ts` reads the TypeScript syntax
tree, the settings schema and the manifests; `i18n.test.ts` fails for a visible
text outside `tr()`, a text without a translation, an entry nobody uses, other
values in the translation, and an access key used twice in a German menu.

**The language is a setting** (`ui.language`: system, en, de) read before the
first panel registers. `tr` reads a Solid signal, so the open windows switch
without a restart. Tables filled at import use `mark('…')` and translate where
they show. Commands, panels and settings keep their English titles as data;
they are translated on display, and the searches of commands and settings take
both languages.

**Monaco brings its own German texts**, which it reads once while loading:
they follow after Reload Window.

Terms follow the German Visual Studio, with the polite form.

## Consequences

- What other programs say stays English: compiler, linker, GDB, CMake, the
  language servers. So do errors from the Rust core, refactord's findings and
  the log: people search for them by their English text, and bug reports stay
  readable.
- Third-party plugins are shown as they are; the plugin API has no
  translations yet.
- Changing an English text means changing its key in `de.ts`; the test says so.
- E2E profiles set `ui.language` to `en`, so they pass on any Windows.
