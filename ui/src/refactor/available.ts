import { mark } from '../i18n/i18n.ts';
/**
 * Which refactorings apply at the cursor: one table for the editor's context
 * menu, the Refactor list (Ctrl+Shift+R) and the light bulb (refactoring
 * spec §1). The rules are a guide, not a check: the engine decides and says
 * why it refuses. So when the symbol is not known (the language server is
 * still starting, the code does not parse), everything for a name is offered.
 */

/** What clangd's hover says about the name at the cursor. */
export interface SymbolInfo {
  /** clangd's kind: function, instance-method, field, variable, macro, … */
  kind: string;
  /** Declared inside a function. */
  local: boolean;
  parameters: boolean;
  /** One of the parameters is a pointer. */
  pointers: boolean;
  /** A macro with arguments. */
  functionLike: boolean;
  /** Its declaration mentions `struct` (a C typedef of one). */
  struct: boolean;
}

export interface CursorContext {
  path: string;
  /** The identifier at the cursor, if it is one (not a keyword). */
  word?: string;
  /** Something is selected. */
  selection: boolean;
  /** The cursor is on a number, character or string. */
  literal: boolean;
  symbol?: SymbolInfo;
  /** What the name is here, if known: a use, or its declaration or definition. */
  role?: 'use' | 'declaration' | 'definition';
}

export interface Refactoring {
  command: string;
  /** `&` marks the access key. */
  label: string;
  /** The editor's code action kind: it groups the Ctrl+. list. */
  kind: string;
  /** Offered, but it needs a selection first. */
  disabled?: boolean;
}

const CXX_FILE = /\.(c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i;
const HEADER = /\.(h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i;

const KEYWORDS = new Set(
  `alignas alignof asm auto bool break case catch char char8_t char16_t char32_t class concept const consteval
  constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast
  else enum explicit export extern false final float for friend goto if inline int long mutable namespace new noexcept
  nullptr operator override private protected public register reinterpret_cast requires restrict return short signed
  sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid
  typename typeof union unsigned using virtual void volatile wchar_t while
  define elif elifdef elifndef endif error ifdef ifndef include line pragma undef warning`.split(/\s+/),
);

/** `word` is a name of the program: not a keyword, a number or a directive. */
export const isName = (word: string | undefined): word is string =>
  !!word && /^[A-Za-z_]\w*$/.test(word) && !KEYWORDS.has(word);

/** Read clangd's hover text: its heading is "### <kind> `<name>`". */
export function parseHover(markdown: string): SymbolInfo | undefined {
  const kind = /^### ([a-z-]+) `/.exec(markdown.trimStart())?.[1];
  if (!kind) return undefined;
  return {
    kind,
    local: /^\/\/ In (?!namespace )/m.test(markdown),
    parameters: /^Parameters:/m.test(markdown),
    pointers: /^- `[^`]*\*/m.test(markdown),
    functionLike: /^#define \w+\(/m.test(markdown),
    struct: /\bstruct\b/.test(markdown),
  };
}

interface Rule extends Refactoring {
  when: (c: CursorContext) => boolean;
}

/** The name at the cursor is (or may be) one of `kinds`. */
const is = (c: CursorContext, ...kinds: string[]) => !!c.word && (!c.symbol || kinds.includes(c.symbol.kind));
const has = (c: CursorContext, what: 'parameters' | 'pointers' | 'local' | 'struct') => !c.symbol || c.symbol[what];
const declared = (c: CursorContext) => c.role !== 'use';
const defined = (c: CursorContext) => c.role === undefined || c.role === 'definition';
const header = (c: CursorContext) => HEADER.test(c.path);
/** A `.h` can be either language; only `.c` is surely not C++. */
const cxx = (c: CursorContext) => !/\.c$/i.test(c.path);

const METHODS = ['instance-method', 'static-method'];
const FUNCTIONS = ['function', ...METHODS];
const CLASSES = ['class', 'struct'];
const MEMBERS = ['field', 'static-property', ...METHODS];

/** In menu order; an inner array is a group between separators. */
const RULES: Rule[][] = [
  [
    {
      command: 'refactor.extractFunction',
      label: mark('Extract Func&tion…'),
      kind: 'refactor.extract',
      when: () => true,
    },
    {
      command: 'refactor.extractVariable',
      label: mark('Extract &Variable…'),
      kind: 'refactor.extract',
      when: () => true,
    },
    {
      command: 'refactor.introduceConstant',
      label: mark('Replace &Literal with Constant…'),
      kind: 'refactor.extract',
      when: (c) => c.literal,
    },
  ],
  [
    {
      command: 'refactor.inline',
      label: mark('&Inline'),
      kind: 'refactor.inline',
      when: (c) => is(c, 'function', 'type-alias') || (is(c, 'variable') && has(c, 'local')),
    },
    {
      command: 'refactor.inlineHere',
      label: mark('Inline Here Onl&y'),
      kind: 'refactor.inline',
      when: (c) => c.role !== 'definition' && (is(c, 'function') || (is(c, 'variable') && has(c, 'local'))),
    },
  ],
  [
    {
      command: 'refactor.changeSignature',
      label: mark('Change Si&gnature…'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'constructor', ...FUNCTIONS),
    },
    {
      command: 'refactor.introduceParameterObject',
      label: mark('Introduce Parameter O&bject…'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'constructor', ...FUNCTIONS) && has(c, 'parameters'),
    },
    {
      command: 'refactor.constPointerParameters',
      label: mark('Add const to Pointer &Parameters'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'constructor', ...FUNCTIONS) && has(c, 'pointers'),
    },
    {
      command: 'refactor.makeStatic',
      label: mark('M&ake Static'),
      kind: 'refactor.rewrite',
      when: (c) => cxx(c) && is(c, 'instance-method'),
    },
    {
      command: 'refactor.makeConst',
      label: mark('Make C&onst'),
      kind: 'refactor.rewrite',
      when: (c) => cxx(c) && is(c, 'instance-method'),
    },
    {
      command: 'refactor.toFreeFunction',
      label: mark('Convert to &Free Function'),
      kind: 'refactor.rewrite',
      when: (c) => cxx(c) && is(c, ...METHODS),
    },
    {
      command: 'refactor.toMemberFunction',
      label: mark('Convert to &Member Function'),
      kind: 'refactor.rewrite',
      when: (c) => cxx(c) && is(c, 'function') && has(c, 'parameters'),
    },
    {
      command: 'refactor.encapsulateField',
      label: mark('&Encapsulate Field…'),
      kind: 'refactor.rewrite',
      when: (c) => cxx(c) && is(c, 'field'),
    },
    {
      command: 'refactor.macroToConstant',
      label: mark('Macro to &Constant…'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'macro') && !c.symbol?.functionLike,
    },
    {
      command: 'refactor.macroToFunction',
      label: mark('Macro to &Function'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'macro') && (!c.symbol || c.symbol.functionLike),
    },
    {
      command: 'refactor.opaqueStruct',
      label: mark('Struct to Opa&que Handle…'),
      kind: 'refactor.rewrite',
      when: (c) => header(c) && declared(c) && (is(c, 'struct') || (is(c, 'type-alias') && has(c, 'struct'))),
    },
  ],
  [
    {
      command: 'refactor.extractInterface',
      label: mark('E&xtract Interface…'),
      kind: 'refactor.extract',
      when: (c) => cxx(c) && is(c, 'instance-method', ...CLASSES),
    },
    {
      command: 'refactor.extractSuperclass',
      label: mark('Extract S&uperclass…'),
      kind: 'refactor.extract',
      when: (c) => cxx(c) && is(c, ...CLASSES, ...MEMBERS),
    },
    {
      command: 'refactor.extractClass',
      label: mark('Extract Cla&ss…'),
      kind: 'refactor.extract',
      when: (c) => cxx(c) && is(c, ...CLASSES, ...MEMBERS),
    },
    {
      command: 'refactor.pullMembersUp',
      label: mark('Pull Members Up…'),
      kind: 'refactor.move',
      when: (c) => cxx(c) && is(c, ...CLASSES, ...MEMBERS),
    },
    {
      command: 'refactor.pushMembersDown',
      label: mark('Push Members Do&wn…'),
      kind: 'refactor.move',
      when: (c) => cxx(c) && is(c, ...CLASSES, ...MEMBERS),
    },
  ],
  [
    {
      command: 'refactor.moveToSource',
      label: mark('Move Definition to &Source'),
      kind: 'refactor.move',
      when: (c) => header(c) && defined(c) && is(c, 'constructor', 'destructor', ...FUNCTIONS),
    },
    {
      command: 'refactor.moveToHeader',
      label: mark('Move Definition to &Header'),
      kind: 'refactor.move',
      when: (c) => !header(c) && defined(c) && is(c, 'constructor', 'destructor', ...FUNCTIONS),
    },
    {
      command: 'refactor.moveToFile',
      label: mark('Move to &File…'),
      kind: 'refactor.move',
      when: (c) => header(c) && declared(c) && is(c, 'function', ...CLASSES),
    },
    {
      command: 'refactor.moveToNamespace',
      label: mark('Move to &Namespace…'),
      kind: 'refactor.move',
      when: (c) => cxx(c) && declared(c) && is(c, 'function', ...CLASSES),
    },
    {
      command: 'refactor.safeDelete',
      label: mark('Safe &Delete'),
      kind: 'refactor.rewrite',
      when: (c) => is(c, 'variable', 'enum', 'union', 'type-alias', 'constructor', ...CLASSES, ...MEMBERS, 'function'),
    },
  ],
  [
    {
      command: 'refactor.createMatching',
      label: mark('&Create Matching Header/Source'),
      kind: 'refactor.move',
      when: () => true,
    },
    {
      command: 'refactor.makeFileLocal',
      label: mark('Ma&ke Definitions File-Local'),
      kind: 'refactor.rewrite',
      when: (c) => !header(c),
    },
    {
      command: 'refactor.renameFile',
      label: mark('&Rename or Move File…'),
      kind: 'refactor.move',
      when: () => true,
    },
  ],
];

/** Work on the whole file, so they are no answer to "what can I do here?". */
const FILE_LEVEL = new Set(['refactor.createMatching', 'refactor.makeFileLocal', 'refactor.renameFile']);
export const isFileLevel = (r: Refactoring) => FILE_LEVEL.has(r.command);

const NEEDS_SELECTION = new Set(['refactor.extractFunction', 'refactor.extractVariable']);

/** The refactorings that apply, in groups; empty when the file is not C or C++. */
export function refactoringsFor(c: CursorContext): Refactoring[][] {
  if (!CXX_FILE.test(c.path)) return [];
  return RULES.map((group) =>
    group
      .filter((r) => r.when(c))
      .map(({ command, label, kind }) =>
        NEEDS_SELECTION.has(command) && !c.selection
          ? { command, label, kind, disabled: true }
          : { command, label, kind },
      ),
  ).filter((group) => group.length > 0);
}
