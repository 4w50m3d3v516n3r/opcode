# ADR-023: Change signature and introduce parameter object

Status: Accepted (R2)

## Context

Spec §2.2 asks for change signature: add, remove, reorder and rename
parameters, change their types and default values, and `const`, `noexcept`
and `[[nodiscard]]`, updating every call site, declaration, definition and
every override in the hierarchy. A new parameter gets a value at the call
sites chosen by the user. R2's acceptance is a virtual function with three
overrides and 50+ call sites that still builds and passes its tests, and
spec §6 budgets 10 s for the preview of a change with 200 call sites.
clangd has nothing comparable. Introduce parameter object is the same
operation plus a new struct.

## Decision

Two engine methods, checked like the others (ADR-021): the planned text of
every candidate translation unit is parsed again in every configuration;
errors the change adds are a `compile` blocker. Overload resolution is
compared too: a call of the function that would reach another overload, or a
call of another overload that would reach this function, is a `clash`
blocker, because such code may compile and do something else.

1. **`signature/describe`** (the function at the cursor: a declaration, a
   definition or a call): its parameters as written (type, name, default
   argument), the return type, `const`, `noexcept`, `[[nodiscard]]`, whether
   it is virtual, and the functions it is one with: its redeclarations and,
   for a virtual function, every function it overrides or that overrides it,
   across the whole hierarchy (the component of rename, ADR-019, over
   override edges only). The dialog is filled from it.
2. **`signature/plan`** with the new signature: a list of parameters, each
   either an old one by index (possibly renamed, retyped, with another
   default) or a new one with its type, name, optional default and its
   value at the call sites: `default` (nothing at calls when the parameter
   has a default and nothing after it is passed, else the default's text),
   a literal, or `todo` (`/* TODO: name */ {}` and a `todo` warning per call).
   Also the return type and the three qualifiers.

**Declarations and definitions** of every function in the component get the
new parameter list. A parameter that only moved keeps its text as written
(attributes, comments); a changed one is written from its type and name.
Default arguments stay where C++ allows them: on the declaration that had
them, or on the first declaration for a new one; a default that would be
followed by a parameter without one is a blocker before anything is
parsed. A renamed parameter is renamed in each body; a removed one that a
body uses is a blocker naming the body.

**Call sites:** every call whose callee is a function of the component
(direct, member, through a base class pointer, qualified). The arguments are
taken from the file as written and put in the new order; a removed
argument goes (with a warning when it has side effects, since it is no
longer evaluated); reordering two arguments that both have side effects
warns too (their order of evaluation was unspecified, but GCC's may change).
An argument omitted for its default is spelled out when a later argument
now has to be written.

**What is listed, not changed:** a call spelled in a macro body (blocker for
that call: the macro would change for all its uses); the function's address
taken (`&f`, a callback, a `std::function`): its type changes, a blocker
naming the place; a dependent call in a template (`t.f(x)` with `t`
dependent) whose name matches: a warning (NeedsReview), as for rename; a
call in code no configuration compiles: a warning.

**Names:** a renamed or new parameter must not capture a name its body
uses: every name in every changed body must still refer to the same
declaration after the change (the binding check of inline, ADR-021), else
a `clash` blocker.

**Refused, with the reason:** operators, conversion functions, constructors
and destructors (their calls are not written as calls; constructors come
later, with `make_unique`-style forwarding listed), C variadic functions
when the `...` would move, functions declared in a file the guard blocks,
and a function with no definition and no declaration in the project.

**Introduce parameter object:** the selected parameters (in the dialog)
become a struct declared before the function's first declaration (named by
the user, members named and typed like the parameters, default member
initializers from the defaults); the function takes it by `const &` (by
value for C, which has no references) where the first of them was;
in each body `p` becomes `params.p`; at each call the arguments become
`Struct{a, b}` (C: a compound literal `(struct S){a, b}`). Same checks.

**UI:** Edit > Refactor > Change Signature… (Ctrl+R Ctrl+S) opens a dialog
filled from `signature/describe`: a parameter table (name, type, default,
value at calls) with Add, Remove, Up, Down; the return type; the three
qualifiers; Preview. Keyboard only, like the rest. The plan always opens
the preview (never applied at once): a change of signature is never
local.

**Implementation notes (R2):** the dialog (`ui/src/refactor/ChangeSignature.tsx`)
keeps its rules in `signature.ts`, tested without the DOM: names are
identifiers and distinct, a default is followed only by defaults, C has no
defaults, a new parameter needs a default or a value at the calls, and an
unchanged signature cannot be previewed. Keys: Tab between fields,
Alt+Up/Alt+Down move the current parameter, Alt+A adds, Alt+R removes,
Enter previews, Escape cancels. A line under the table shows the new
signature as it will read. `refactor_describe_signature` and
`refactor_change_signature` share the candidate search of rename (files
that mention the name, capped at the search limit with a `partialSearch`
warning); the plan is atomic, so unchecking a call site in the preview
makes it Unsafe.

**Parameter object, as built:** `signature/plan` takes
`parameterObject: {type, name, members}` in place of `parameters`. The
struct goes at namespace scope before the first declaration of the
hierarchy's root, before its outermost class when it is a member, and
before the comment that documents it; its members are typed as written
there and named as in the definition. The new parameter is a `const &`
unless a body changes a member (clang's `ExprMutationAnalyzer`): then it is
passed by value, like the parameters were. Calls write `S{...}`, qualified
with the struct's namespace outside it; arguments the call left to their
defaults are left out, so the member initializers apply. A declaration
already named like the struct in its namespace, an enclosing or nested one,
or in a class is a `clash` blocker; a local named like the new parameter is
caught by the binding check. Known limits, refused by the compile check
with the compiler's message: parameter types or defaults that name
something of the member function's class (the struct is outside it), and
arguments that narrow (braced initialization forbids it).

## Consequences

- One missed call breaks the build; the parse check of every candidate unit
  in every configuration finds it before applying. Candidates are the files
  that mention the function's name (the overrides share it), so a call
  through a macro defined elsewhere that builds the name is not a candidate;
  token pasting of the name is already blocked like in rename.
- The binding check makes parameter renames as safe as rename.
- Speed: parsing every candidate in every configuration is the cost, as for
  rename; parallel TUs (cores / 2) and the progress and cancellation of
  rename apply. The 200-call-site budget is not measured: the benchmark
  was dropped from R2 (REFACTORING_PLAN.md).
