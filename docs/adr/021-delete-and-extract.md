# ADR-021: Safe delete, extract and inline — the engine's own, with clangd as the fallback

Status: Accepted (R1)

## Context

Spec §10 asks for safe delete, extract variable/function and inline "where
clangd is weaker". clangd has no safe delete. Its Extract Variable always
names the variable `placeholder`, extracts one occurrence and does not check
the name. Its Extract Function refuses a selection with `return`, with a
variable declared inside and used after it, and in several other cases that
are common in real code. Both tweaks stay available under Refactor… (R0);
this ADR is about the engine's own versions.

## Decision

**Safe delete** (`delete/plan`). The engine indexes the candidate files in
every configuration (as rename does, ADR-019) and deletes every declaration
and the definition of the symbol at the cursor, with whole lines, the
comment directly above and one of two blank lines left behind. It refuses,
with the places listed:

- `used`: any reference in any configuration, overrides, specializations,
  and members defined outside a class;
- `maybeUsed`: the name in an inactive branch, a dependent name or an
  unexpanded macro definition;
- `undeletable`: a declaration that cannot go alone (an enumerator, a
  parameter, one of several declarators, a friend, one written by a macro,
  an initializer with side effects).

After planning, the files are parsed without the symbol: a declaration that
is still there blocks (`incomplete`), new errors are warnings.

**Extract variable** (`extract/variable`). The selection must be a whole
expression that runs exactly once per run of its statement. The engine
refuses, with the reason, the right side of `&&`/`||`, a `?:` branch, a loop
condition, an `if` body without braces, a statement after a label, and
unevaluated operands. prvalues become `auto` (the spelled type in C and
before C++11), lvalues references (refused in C, where a variable would be a
copy), dependent expressions `auto &&` with a warning. The other
occurrences in the block are separate edits, selected only when the value
provably cannot differ: no side effects, and only locals that the function
never writes. Side effects that are _sequenced_ before the expression (a
comma's left side, an earlier declarator, an `if` init, C++17 assignment and
shift order) are an `order` warning. Other arguments of the same call are
not, because their order was never guaranteed.

**Extract function** (`extract/function`). The selection is whole
statements of one block; the new function is `static` and goes directly
before the enclosing one (or its class), inside the same namespace. A name
declared inside the function that is no variable (an enumerator, a type, a
structured binding, a `using`) cannot follow: the selection is refused,
unless the declaration is selected too. Parameters:

- an outside local that is only read is passed by value, or by
  `const T &` for a class;
- a local that may be written (assigned, incremented, its address taken,
  bound to a non-const reference, a non-const member called) is passed by
  `T &`; in C it is passed by `T *` and its uses become `(*x)`;
- an array is passed by reference in C++ and as a pointer in C.

One variable declared in the selection and used after it is returned. A
`return` inside the selection:

- at the end of the function, the call is returned;
- in the middle of a `void` function, the function returns `bool` and the
  call becomes `if (f(…)) return;`;
- in the middle of another function, the function returns `std::optional`
  (C++17 and later).

Refused with the reason: members (`this`), `__func__`, `break`/`continue`/
`case`/`goto` leaving the selection, static locals, several variables used
after it, templates, variadic arguments.

**Inline variable** (`inline/plan`). Every use of a local variable (or
only the use at the cursor) becomes its initializer, in parentheses only
where the operator precedence at the use needs them, and the declaration
line goes. The variable must not change after its declaration. A
reference is replaced by the object it names (a variable or a `.` member
of one). An initializer with side effects, or one that reads something
that may change, is inlined only into a single use that runs exactly once
in the next statement, with nothing that may change it sequenced before.
Refused with the reason: another type (an implicit conversion or a
converting constructor would be lost at the use), several declarators, a
declaration in a condition or without `=`, a use in a macro, and the name
in code no configuration compiles. Uses are collected over all
configurations, so a use in one configuration's `#ifdef` is inlined too.

**Inline typedef / alias** (`inline/plan` on a type alias). Like safe
delete it indexes the candidate files in every configuration. Every use,
with its qualifier (`ns::`, `S::`, `typename`), becomes the aliased type as
written; every declaration goes with its lines. `typedef struct S {…} T;`
keeps the struct: only `typedef` and `T` go, and uses become `S` (C:
`struct S`). Refused with the reason: alias templates; dependent,
cv-qualified, pointer, reference, array and function types (`const T x` and
`T a, b` would change meaning); unnamed structs; several names in one
declaration; a macro; different types in different configurations. A use
through a macro (`macro`) or in code no configuration compiles
(`maybeUsed`) blocks. After the edit every replaced place must name the
same canonical type, else `clash` (a name found in another scope that still
compiles).

**Inline function** (`inline/plan` on a function). Every call in the
candidate files and configurations (or only the call at the cursor) becomes
the body. A body that is one `return` statement replaces the call
expression, parenthesized where the precedence needs it. A `void`
function's statements replace a call statement at its indentation. An
argument replaces its parameter only when that keeps its type (no
conversion is lost), its value (the parameter is not written; a non-const
reference parameter gets a variable), and how often it runs (no side
effects, or one use that runs exactly once in a body without side effects).
Otherwise, in statements, the parameter becomes a local in a block; in an
expression the call is refused with the reason. With every call inlined
and no other use (address taken, a macro, an inactive branch), the
declarations and the definition go; otherwise a `kept` warning. Refused:
members, templates, variadic, recursive functions, `main`, goto, static
locals, other body shapes, default arguments, calls in macros.

**Checks for all of them.** The result is parsed again in every configuration.
A clash is a blocker: the new name refers to something else at the
replaced places, captures an existing use, the call resolves to another
function, or a name of an inlined initializer, body or argument refers to
another declaration at the use. New errors are a `compile` blocker.

**UI and verification.** Safe Delete is on Alt+Delete. Extract Variable is
on Ctrl+R Ctrl+V (also Ctrl+Alt+V), Extract Function on Ctrl+R Ctrl+M, Inline
on Ctrl+R Ctrl+I (the Visual Studio chords; Ctrl+Alt+letter is AltGr on many keyboard layouts). An
extract or inline that is Safe and changes nothing else applies at once; anything
else opens the preview. Delete verifies at the build level; the extracts and
inline at the parse level (ADR-018).

## Consequences

- Extract function does not yet make member functions or templates; those
  selections fall back to clangd's tweak. This is an R1 risk, listed at the
  gate.
- Inline function handles free functions with one `return` or `void`
  bodies; member functions, templates and early returns fall back to
  clangd's tweak under Refactor….
- Read/write classification is conservative: an unknown use counts as a
  write, so a parameter can be a reference where a value would do. It is
  never the other way round.
- Every refusal and blocker above has a negative golden case; every kind of
  result has a positive one that builds and behaves like the input.
