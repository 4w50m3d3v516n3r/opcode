# ADR-007: Editor and language-feature architecture

Status: Accepted (M1)

## Context

M1 brings Monaco, language servers (clangd, asm-lsp) and plugin-provided
language features. Constraints: cold start < 800 ms, keystroke → paint < 16 ms,
"everything is a plugin", servers must not take the IDE down.

## Decision

**Monaco, lazily, without its language services.** The shell bundle never
imports Monaco; the first editor tab loads `editor.api` + `features/register.all`
(~2.7 MB, on demand). None of Monaco's bundled languages or TS/JSON/CSS
workers are included. Languages come only from plugin contributions
(`contributes.languages` + `contributes.grammars`, Monarch JSON or the
built-in C++ tokenizer). xterm.js and the Markdown renderer are lazy as well.
The startup chunk is 130 KB.

**One shared editor instance.** Editor tabs are dynamic panels
(`editor:<path>`). They swap the model and view state of a single Monaco
editor whose DOM node moves between tabs. Switching tabs therefore costs a
model swap, not an editor construction.

**Language servers: process in Rust, protocol in the UI.** `opcode-lsp-host`
only spawns, frames JSON-RPC and reports exits. The LSP client (initialize,
document sync, server→client requests, Monaco provider mapping) lives in the UI,
where Monaco's providers are. Servers are plugin contributions
(`contributes.languageServers`: command, args with `${msys2Root}`/`${userHome}`,
search paths, a path setting, an install hint, `disabledFeatures`). They start
on the first document of one of their languages and restart with backoff
(1/2/4 s, give up after 3 crashes in 60 s). A UI reload stops them all.
Spawn generations make sure a late exit of a killed server never removes its
replacement.

**Plugin language features go through the worker protocol.** Plugins register
hover/completion providers per language. The host registers a Monaco provider
that calls the worker with a `DocRef`, and the document text is sent only when
the worker lacks that version. Providers time out after 3 s and return nothing
rather than blocking the editor. Plugins also get cursor events, the active
document, `replaceSelection`/`setText` (`editor` permission) and Markdown
panels (rendered with marked + DOMPurify, so plugins never inject HTML).

**Built-in language support is plugins.** `lang-c-cpp` (clangd + C/C++
tokenizer), `lang-nasm`, `lang-gas`, `asm-lsp` and `asm-docs` are ordinary
bundled plugins. Only `asm-docs` runs code, and it is built from TypeScript
with esbuild into one ESM file (ADR-003).

## Consequences

- asm-lsp's hover/completion are disabled in favour of asm-docs (richer, our
  data); its definitions/references/symbols are used.
- Monaco's chord keybindings (`Ctrl+K …`) collide with the IDE's chord
  resolver. The IDE re-binds the useful ones (`Ctrl+K Ctrl+C/U`) to Monaco
  actions through the `editor.action` command.
- Editor tabs are not restored after a restart yet (Q22).
