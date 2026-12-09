# ADR-022: Move — definitions, symbols, namespaces and matching files

Status: Accepted (R1)

## Context

Spec §10 asks for moving a function or class to another file or namespace
(with include fixup and forward declarations), for move to header / move to
source, and for creating the matching header or source of a file. clangd
offers Define Outline and Define Inline for one function, into an existing
file, without checking other configurations. Everything else is new.

## Decision

Four engine operations, each a plan in planRename's shape, checked like the
others (ADR-021): re-parse every candidate translation unit in every
configuration after the edit; errors the edit adds are a `compile` blocker,
names that would resolve elsewhere a `clash`.

1. **Move to source / move to header** (`move/definition`, the function at
   the cursor). _To source_: a function defined in a header gets its body in
   the matching source (the same stem among the candidate files, else
   created next to the header); the header keeps a declaration. The
   definition is written with the name qualified by its classes and
   namespaces (`int Rect::area() const`), without default arguments,
   `static`, `virtual`, `override`, `final`, `explicit` and `inline`; a
   return type declared in the class is qualified. The source includes the
   header (added when missing). _To header_: the opposite; a free function
   becomes `inline`, a member function is defined in its class. Includes the
   body needs and the header does not have are copied from the source,
   respelled for the header's folder. Refused with the reason: templates
   (to source), `constexpr`/`consteval`, internal linkage, `friend`
   definitions, function-try-blocks, a body written by a macro, a function
   declared more than once in the header.
2. **Create matching header / source** (`files/createMatching`). For a
   source: a header with `#pragma once`, the includes the declarations need
   and a declaration of every function with external linkage the source
   defines, and the source includes it. For a header: a source that
   includes it and gets the bodies of its non-template inline functions
   (move to source for each). The new file is added to the CMake target of
   its counterpart.
3. **Move to file** (`move/file`): a free function or a class (with its
   out-of-line members) moves to another header (created when missing); its
   definitions move to that header's matching source. Every candidate file
   that uses the symbol and does not include the target gets
   `#include "target.h"`; the origin header includes it when it still needs
   the symbol, or declares it forward (`class X;`) when it only names it
   through pointers and references. Includes the moved code needs are
   copied as in 1.
4. **Move to namespace** (`move/namespace`): the declarations and
   definitions are wrapped in the namespace (opened and closed around them,
   or merged into an adjacent block of the same namespace), and every use
   outside it is qualified. Refused with the reason when a use is in a
   macro, an inactive branch or a template's dependent name, or when the
   qualified name would be ambiguous.

Created files come back as `{path, create: true}` next to the edits; the
plan creates them, and undo deletes them.

## Implementation (R1)

`move/definition`, `files/createMatching`, `move/file` and `move/namespace`
in `opcode-refactord` (`move.cpp`, `move_file.cpp`, `move_namespace.cpp`; the
shared plan, include and line helpers in `move_internal.h`). The app finds the
counterpart (the same stem next to the file or in a sibling
`src`/`source`/`include`/`inc` folder; a new source is `.c` when its folder
has only C sources) and lists every source the engine creates in a CMake list
that names a file of its folder (`notInBuild` otherwise). Refactor menu: Move
Definition to Source / to Header (applied at once when Safe), Move to File…,
Move to Namespace…, Create Matching Header/Source (always the preview).

What this first version does not do, so far:

- _Move to source_ also drops `static`, `virtual` and `explicit` by token and
  qualifies a return type declared in any enclosing namespace or class;
  _create matching header_ skips member functions (they belong to their
  class: Move to File), `inline`, `constexpr`, templates and functions some
  header declares already, and leaves out (with `notMoved`) those whose
  signature uses a type declared in the source. Comments above a function are
  not copied into a new header.
- _Move to file_ moves from a header only (a function that only a source
  declares is not found); it analyses the first configuration (the check runs
  in all); its candidates are the files that mention the origin header's
  name, so a user that reaches the symbol only through another header gets no
  include of its own (it still compiles while that header includes the
  target). Every user gets the include, even one that reaches it through the
  origin header. Enums are never declared forward.
- _Move to namespace_ wraps each declaration in its own blocks: it does not
  merge them into an adjacent block of the same namespace. Uses are
  qualified relative to the namespace they are in (a name hidden by a nearer
  namespace of the same name is caught by the compile check). Out-of-line
  member definitions inside the old namespace's blocks fail the compile
  check when the new namespace does not enclose them; move them first.
- Round trips: move to source and back is byte-identical (golden); the other
  moves have no inverse that restores the layout.

## Consequences

- Moving templates, friends and functions with several declarations is
  refused; their move stays manual (or clangd's Define Outline/Inline).
- Include fixup adds includes but never removes one that may have become
  unused; that is the job of include-cleaner (clangd's unused-include
  diagnostics).
- Every operation has positive golden cases that build and run like the
  input, negative cases for each refusal, and the round trip "move there and
  back" (spec §8) where the operation has an inverse.
