# ADR-025: Named constants and the C refactorings

Status: Accepted (R2)

## Context

Spec §2.2 asks for a magic number or string to become a named constant
(`constexpr`, `static const` or `#define`, by language and the user's
choice), and for the C-specific refactorings: a function-like macro → a
`static inline` function when the macro is expression-safe (else the
reason), object-like macros → `enum`, `static const` or `constexpr` (C23),
`const` on pointer parameters never written through, file-scope functions
and variables not used elsewhere → `static` (extract to a `static`
function already exists: extract function, ADR-021, makes one in C), and
a struct with its functions → an opaque handle.

Each works on text the preprocessor sees before the compiler does, or on
linkage, which a single translation unit cannot prove. A constant named
like a local the literal is in the scope of silently binds to the local;
a macro whose argument has side effects behaves differently as a function
when the macro evaluates the argument twice; a function made `static` that
another file calls fails only at link time.

## Decision

Engine methods with the checks of ADR-021 (every candidate parsed again in
every configuration; new errors are a `compile` blocker); atomic plans,
always previewed.

1. **Introduce constant** (`constant/introduce`): the literal at the cursor
   (integer, floating, character or string; not in a macro) and the
   user's name and form. Forms by language: C++ `constexpr` (default),
   `static const`, `#define`; C `static const` (default), `#define`,
   `enum` (integers only), `constexpr` when the file is compiled as C23.
   The declaration goes before the top-level declaration that contains the
   first replaced use, inside its namespace. The type is the literal's
   (`constexpr double`, `static const unsigned long`); a string becomes an
   array (`constexpr char NAME[] = "…"`), so `sizeof` does not change.
   Scope `this` replaces the literal at the cursor; `function` and `file`
   replace every equal literal (same type and value; strings by contents)
   in that function or the main file, skipping literals in macros. A
   declaration or macro of that name anywhere the translation unit sees
   is a `clash` blocker (conservative: a local of that name could capture
   a replaced use). A use that needs a constant expression in C (`case`,
   an array size at file scope) fails the recheck with `static const`.
2. **Macro → constant** (`macro/toConstant`): an object-like macro whose
   body is one expression, used only as an expression (every expansion in
   every candidate unit is a whole expression of the same type). Its
   `#define` line becomes the declaration of item 1's forms; uses stay. A
   use in `#if`, `#ifdef`, `defined()` or `#undef`, or an expansion that is
   not a whole expression, is a `preprocessor` blocker naming it.
3. **Macro → function** (`macro/toFunction`): a function-like macro whose
   expansions are each one whole expression. Parameter types come from
   the arguments at every expansion (after promotion and decay); different
   types are a `types` blocker naming two of them; the return type from the
   expansion. Refused: `#` or `##` in the body, variadic macros, a body
   naming something declared after the macro, a parameter used as an
   lvalue (`x = 0`), the macro in a preprocessor condition. A parameter used
   more than once, with an argument that has side effects, is a
   `sideEffects` warning: the function evaluates it once, which is the
   fix, but behaviour changes. The `#define` becomes `static inline T
   NAME(T1 a, …) { return BODY; }` (C++: `inline`); calls stay.
4. **Const pointer parameters**: signature/describe also gives, for each
   parameter `T *p` (a pointer as written, not through a typedef, one
   level, to a non-const object), `constPointer: "const T *"` when no
   definition in the hierarchy mutates the pointee
   (`ExprMutationAnalyzer::isPointeeMutated`, which counts escapes to a
   non-const pointer as writes). The command plans signature/plan with
   those types; the recheck is the proof.
5. **Internal linkage** (`linkage/describe`, `linkage/plan`): the functions
   and variables a source file defines with external linkage, not `main`,
   not declared in a header the file includes, and not named in any other
   candidate (the app searches the project for each name) get `static` on
   every declaration in the file. Uses in other files are a `usedElsewhere`
   blocker naming the file and line.
6. **Opaque handle** (`struct/opaque`): a struct defined in a header moves
   to the source file that defines the functions taking it (the matching
   source, ADR-022); the header keeps `typedef struct S S;` (or `struct
   S;`). Optionally `S *s_create(void)` and `void s_destroy(S *)` are added
   (`calloc` and `free`). Every other unit that reads a member, takes its
   size or declares one by value fails the recheck: a `compile` blocker
   with the place.

**Introduce constant, as built:** `constant/introduce` in `constants.cpp`.
Equal means the same literal kind, type and value (`86400` and `86400L`
differ; strings by their bytes). When the replaced literals lie in
different namespaces the declaration goes at file level before the
outermost declaration around the first one, so every use sees it (the
recheck caught a namespace-level one). `static const` in a C constant
expression (a `case` label, an array size, an enumerator, a bit-field
width) is accepted by clang and GCC as an extension, so the recheck cannot
refuse it: it is a `notConstant` warning naming `enum` and `#define`. Only
the file at the cursor changes; it is the only candidate. The menu item
is Edit > Refactor > Replace Literal with Constant.

**Macros, as built:** `macro/toConstant` and `macro/toFunction` in
`constants.cpp`. Preprocessor callbacks record the macro's one `#define`
(two definitions are refused) and every expansion in every candidate and
configuration; `isParsingIfOrElifDirective`, `Defined`, `Ifdef`, `Ifndef`
and `MacroUndefined` mark preprocessor uses. An expansion is a whole
expression when an expression starts and ends at its edges
(`Lexer::isAtStartOfMacroExpansion` and `isAtEndOfMacroExpansion`); its
arguments are the outermost expressions spelled exactly at their tokens.
A string macro keeps its array type, so `sizeof` does not change. Only
macro → function refuses a result that is assigned to, has its address
taken or its size asked. A name local to a call site that the body uses
is a `name` blocker; a name declared after the macro shows in the
recheck. Continuation lines join into one; a comment after the
`#define` stays after the declaration.

**Linkage and opaque handles, as built:** `linkage.cpp`. A name another
candidate declares or uses stays external with a `usedElsewhere`
_warning_, not a blocker: the command offers every definition of the file
at once, and the rest can still become `static`. An info note says that
only files naming the symbols were searched. The app asks
`linkage/describe` for the names first and then searches the project for
each. The opaque handle takes the source of the same name beside the
header (`.c`, `.cpp`, `.cc`, `.cxx`) and refuses without one; in C++ a
struct with member functions or bases is refused (a PIMPL is the C++
idiom, R3). The definition goes after the source's last `#include`, and
`<stdlib.h>` is added for create and destroy when missing.

## Consequences

- Two engine files: `constants.cpp` (items 1–3: literals and macros share
  the preprocessor's record of definitions and expansions) and
  `linkage.cpp` (items 5–6). Item 4 is a field of change signature.
- `clash` is conservative: a name used anywhere in the unit is refused,
  even where no use could be captured. A precise check would need lookup
  at every replaced place; the user picks another name.
- Macro uses in files outside the candidates (found by the macro's name)
  are not seen, as for every refactoring here.
- Linkage is decided by name search plus parsing: a symbol reached only
  through `dlsym` or an assembler file is invisible. The preview says
  so.
