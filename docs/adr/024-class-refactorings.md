# ADR-024: Class refactorings

Status: Accepted (R2)

## Context

Spec §2.2 lists the refactorings that change a class's members: make a
member function `static` or `const` (only when proven), convert a member
function to a free function and back, encapsulate a field (a getter and
setter, const-correct, every access updated), extract a class, an
interface or a superclass, and pull members up or push them down. Each one
changes declarations in a header and uses in many files, like change
signature (ADR-023), and each can silently change behaviour: a `static`
member that used `this`, a getter that copies where a reference was
expected, a member pulled up that now hides another.

## Decision

All of them are engine methods with the checks of ADR-021: every
candidate translation unit (the files that mention the member's or the
class's name) is parsed again in every configuration with the planned
text; errors the change adds are a `compile` blocker, and the bodies that
change keep their bindings (the binding check of ADR-023). Plans are
atomic and always open the preview.

1. **Make const / make static** reuse `signature/plan` (ADR-023):
   `const: true` already changes every declaration and override in the
   hierarchy. `static: true` is new: refused for virtual functions; a body
   that uses `this` (written or implicit, as clang's `CXXThisExpr` sees
   it) is a `usesThis` blocker naming the first use; `const`, `volatile`
   and ref qualifiers are removed; `static` goes on the declaration in the
   class only. Calls through an object stay valid C++ and are left as
   written (the object is still evaluated); a pointer to the member
   (`&C::f`) changes type and is an `addressTaken` blocker. "Proven" means
   the compiler agrees: for `const`, every member write, call of a
   non-const member and non-const reference to a member is a compile error
   in the recheck, and the plan is blocked with the compiler's message.
   `mutable` members and `const_cast` are accepted, as the language does.
2. **Member → free function** (`member/toFree`): a non-virtual member
   function of a class (not a template, not a constructor, destructor,
   operator or conversion) becomes a free function in the class's
   namespace, declared after the class. A non-static one gets a first
   parameter `self` (`const C &` for a const member, else `C &`); in the
   body `m` and `this->m` become `self.m`, `this` becomes `&self` and
   `*this` becomes `self`. Calls: `o.f(a)` → `f(o, a)`, `p->f(a)` →
   `f(*p, a)`, `f(a)` inside the class → `f(*this, a)`, `C::f(a)` for a
   static one → `f(a)`. Members the body uses that are not public are a
   `private` blocker naming them (no `friend` is added behind the user's
   back).
3. **Free → member function** (`member/fromFree`): a free function whose
   first parameter is a class of the project by reference or pointer
   moves into that class, `const` when the parameter is to const. (A
   function without such a parameter would need the user to name the
   class: not offered.) In the body the parameter's member accesses lose
   it (`c.m` and `c->m` → `this->m`), `c` alone becomes `*this` and `&c`
   becomes `this`. Calls: `f(o, a)` → `o.f(a)`, `f(p, a)` → `p->f(a)`.
   The declaration goes at the end of the class's public part (a `public:`
   label is added when the class ends in another), the definition becomes
   `R C::f(...)`.
4. **Encapsulate field** (`field/encapsulate`): a non-static data member
   becomes private and gets a getter and a setter, named by the user
   (defaults `x()` / `setX()` with the field renamed `x_`, or `getX()` /
   `setX()` keeping the name). The getter is `const` and returns by value
   for scalars, pointers and enums, else `const T &`; the setter takes a
   scalar by value, else `const T &` (and is left out for a `const`
   field). Uses outside the class's own members: a read → the getter, a
   plain assignment whose value is unused → the setter, `o.x += v` and
   `++o.x` → `o.setX(o.x() + v)` only when `o` has no side effects, else a
   blocker; the address taken, a non-const reference bound to it, or a
   member pointer is a `reference` blocker naming the place. Uses in the
   class's own members stay direct.
5. **Extract interface** (`class/extractInterface`): chosen public member
   functions are declared pure virtual in a new class (virtual destructor
   included) before the class, which derives from it publicly; the
   members get `override`. Nothing else changes, so no use breaks.
6. **Extract superclass** (`class/extractSuperclass`): chosen members
   (data and functions, with their access) move to a new base class
   before the class; a member function that uses a member that stays is a
   `staysBehind` blocker naming it (move it too, or make it virtual by
   hand). Accesses do not change: the members are inherited.
7. **Pull members up / push members down** (`class/pullUp`,
   `class/pushDown`): a member moves from a class to its direct base, or
   from a base to every direct derived class. Pull up: the member must not
   use members of the derived class, the base must not already have a
   member of that name, and the base's definition must be in the project.
   Push down: no use of the member through the base (a `Base &` or
   `Base *`) may remain, else a `usedThroughBase` blocker naming the use;
   each derived class gets its own copy. Virtual-ness and access are kept;
   a pure virtual declaration stays in the base when pushing down an
   override's body.
8. **Extract class** (`class/extractClass`): chosen data members, and the
   member functions that use only them, move to a new class; the old class
   holds it as a member named by the user (`part_`). Uses become
   `part_.m` inside the class and `o.part_.m` outside, where the member was
   public; a moved function that a caller reaches through the old class is
   kept as a forwarding member when it was public.

Where the new class or struct goes, and the includes and forward
declarations of the code that moves, follow the moves (ADR-022): before
the class in its header, or in a new header the user names.

**Refused, with the reason:** templates and members of class templates,
classes declared in a file the guard blocks, unions, members declared by a
macro, and anything whose class has no definition in the project.

**As built (R2):** make static, make const, member → free and free →
member are modes of `signature/plan` (`static`, `const`, `toFree`,
`toMember`), sharing its collection, hierarchy, call rewriting and
recheck. The declaration a change writes in a new place (after or before
a class, inside one) is found again by where its name lands, so the
binding and overload checks of the recheck cover it; a body moved out of
its class is checked by the compile check only. Deleting a declaration
takes its comment and one blank line with it. Member → free adds a
forward declaration and the function's declaration before the class when
the class's own inline bodies call it.

**Encapsulate field, as built:** `field/encapsulate` in `fields.cpp`. The
user names the getter, the setter (none when empty) and the field; the
three must differ, since a getter named like its field cannot exist
beside it. A public field's line becomes the accessors (its comment stays
above them) and the field moves to a private part at the end of the
class; a protected or private field stays and gets the accessors in a
public part at the end. Uses are classified through the parent map,
overloaded `=`, `op=`, `++` and `--` of class types like the built-in
ones; any other use that may write (a non-const member call, a
non-const reference) is a `reference` blocker. Derived classes go through
the accessors too; the class's own members, its constructor's initializer
list and its out-of-line members follow a rename only. A field declared
together with others (`int w, h;`), an array and a reference are refused.

**Class refactorings, as built:** one method pair in `classes.cpp`,
`class/describe` (the class at the cursor, its members with kind, access
and signature, its bases) and `class/plan` with a `mode`
(`extractInterface`, `extractSuperclass`, `extractClass`, `pullUp`,
`pushDown`) and the members as indices into describe's list. Differences
from the design above:

- Extract superclass and pull up make a moved private member protected:
  the code that stays in the derived class could not reach it otherwise.
  Moved members are grouped under access labels at the new place.
- A constructor that initializes a moved data member is a `ctorInit`
  blocker (give it a default member initializer first); this covers the
  layout case of extract superclass and pull up.
- Push down also blocks when a member that stays uses a non-virtual
  member that goes down. A derived class that has a member of the same
  name keeps it (its override); a field of that name is a `clash`.
  Out-of-line definitions are copied, requalified, after the original.
- Extract class moves non-static, non-virtual members; the new data
  member takes the place of the first one moved, so its access is that
  member's. Every use outside the moved bodies gets `part.` before the
  member's name (`o.x` → `o.part.x`, `x` → `part.x`), which is one
  insertion whatever the form; a member pointer, a qualified name
  (`C::x`) or a use in a macro is a `use` blocker. The default names in
  the dialog are `<Class>Part` and `part`.
- Static data members, operators, member templates, constructors and
  destructors are not offered; a nested, local or template class and a
  union are refused.

## Consequences

- One engine file per family (`members.cpp`, `fields.cpp`, `classes.cpp`)
  reusing the collection, the edit list and the recheck of
  `signature.cpp`: the recheck is the proof of make const and of the
  access rules, so its messages must be readable on their own.
- Calls through an object to a member made static are not rewritten: the
  code stays as the user wrote it, and a later clang-tidy fix can do it.
- Encapsulating a field used through a non-const reference cannot be done
  without changing what the reference means; it is listed, never guessed.
- Extract class and push down change the layout of objects (and their
  size): code that depends on `sizeof` or `offsetof` is not detected beyond
  the compile check, which is said in the preview's warning.
