/**
 * Lazy Monaco loader. Only the editor core + editor features are bundled;
 * languages come from plugin contributions (no built-in language services).
 */

import type { GrammarContribution, LanguageContribution } from '@opcode/api';
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createEffect, createRoot } from 'solid-js';
import { type DiscoveredPlugin, pluginUrl } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { currentTheme, currentTokens } from '../core/theme.ts';
import { language } from '../i18n/i18n.ts';

export type MonacoApi = typeof Monaco;

let monacoPromise: Promise<MonacoApi> | undefined;
let monacoInstance: MonacoApi | undefined;

export function monacoIfLoaded(): MonacoApi | undefined {
  return monacoInstance;
}

export function loadMonaco(): Promise<MonacoApi> {
  monacoPromise ??= (async () => {
    // Sets a global that Monaco's modules read while they load.
    if (language() === 'de') await import('monaco-editor/nls/lang/de.js');
    const [api, { default: EditorWorker }] = await Promise.all([
      import('monaco-editor/editor/editor.api.js'),
      import('monaco-editor/editor/editor.worker.js?worker'),
      import('monaco-editor/features/register.all.js'),
    ]);
    (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
      getWorker: () => new EditorWorker(),
    };
    monacoInstance = api;
    await keepHoversAlive(api);
    applyLanguages(api);
    createRoot(() => createEffect(() => applyTheme(api, currentTokens(), currentTheme()?.kind ?? 'dark')));
    return api;
  })();
  return monacoPromise;
}

/**
 * Monaco has one hover factory for the page, and each new editor puts its own
 * there. Once that editor is disposed (the refactoring preview's, the assembly
 * view's), whatever makes a hover throws: the Ctrl+. list came up blank, for
 * good. So the factory always goes back to services that are never disposed.
 */
async function keepHoversAlive(m: MonacoApi): Promise<void> {
  const [{ setHoverDelegateFactory }, { StandaloneServices }, { WorkbenchHoverDelegate }, { IInstantiationService }] =
    await Promise.all([
      import('monaco-editor/base/browser/ui/hover/hoverDelegateFactory.js'),
      import('monaco-editor/editor/standalone/browser/standaloneServices.js'),
      import('monaco-editor/platform/hover/browser/hover.js'),
      import('monaco-editor/platform/instantiation/common/instantiation.js'),
    ]);
  const factory = (placement: string, instantHover: boolean) =>
    StandaloneServices.get(IInstantiationService).createInstance(
      WorkbenchHoverDelegate,
      placement,
      { instantHover },
      {},
    );
  // The event comes before the editor's constructor sets its own factory.
  m.editor.onDidCreateEditor(() => queueMicrotask(() => setHoverDelegateFactory(factory)));
}

// ---------- theme -------------------------------------------------------------

/** Our semantic tokens → Monaco token names emitted by grammars. */
const TOKEN_RULES: [string, string, string?][] = [
  ['comment', 'syntax.comment', 'italic'],
  ['keyword', 'syntax.keyword'],
  ['keyword.directive', 'syntax.preprocessor'],
  ['string', 'syntax.string'],
  ['string.escape', 'syntax.constant'],
  ['number', 'syntax.number'],
  ['type', 'syntax.type'],
  ['identifier', 'syntax.variable'],
  ['delimiter', 'syntax.punctuation'],
  ['operator', 'syntax.operator'],
  ['annotation', 'syntax.preprocessor'],
  ['macro', 'syntax.macro'],
  ['label', 'asm.label'],
  ['directive', 'asm.directive'],
  ['mnemonic.data', 'asm.mnemonic.data'],
  ['mnemonic.arith', 'asm.mnemonic.arith'],
  ['mnemonic.control', 'asm.mnemonic.control', 'bold'],
  ['mnemonic.simd', 'asm.mnemonic.simd'],
  ['mnemonic.system', 'asm.mnemonic.system'],
  ['register.gp', 'asm.register.gp'],
  ['register.simd', 'asm.register.simd'],
  ['register.segment', 'asm.register.segment'],
  ['register.special', 'asm.register.special'],
  ['immediate', 'asm.immediate'],
  ['memory', 'asm.memory'],
  ['sizeSuffix', 'asm.sizeSuffix'],
  ['sigil', 'asm.sigil'],
];

function applyTheme(m: MonacoApi, t: Record<string, string>, kind: string): void {
  if (!t['surface.0']) return;
  const c = (k: string) => t[k] ?? '#ff00ff';
  const hex = (k: string) => c(k).replace('#', '');
  m.editor.defineTheme('opcode', {
    base: kind === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: hex('text.primary') },
      ...TOKEN_RULES.map(([token, key, fontStyle]) => ({ token, foreground: hex(key), fontStyle })),
    ],
    colors: {
      'editor.background': c('surface.0'),
      'editor.foreground': c('text.primary'),
      'editorGutter.background': c('surface.0'),
      'minimap.background': c('surface.0'),
      'editorLineNumber.foreground': c('text.disabled'),
      'editorLineNumber.activeForeground': c('text.secondary'),
      'editor.lineHighlightBackground': c('surface.hover'),
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': c('surface.selected'),
      'editor.inactiveSelectionBackground': c('surface.active'),
      'editor.wordHighlightBackground': c('surface.active'),
      'editor.findMatchHighlightBackground': c('accent.muted'),
      'editorCursor.foreground': c('accent.base'),
      'editorWhitespace.foreground': c('border.strong'),
      'editorIndentGuide.background1': c('border.subtle'),
      'editorIndentGuide.activeBackground1': c('border.strong'),
      'editorBracketMatch.background': c('accent.muted'),
      'editorBracketMatch.border': '#00000000',
      'editorWidget.background': c('surface.3'),
      'editorWidget.border': c('border.strong'),
      'editorHoverWidget.background': c('surface.3'),
      'editorHoverWidget.border': c('border.strong'),
      'editorSuggestWidget.background': c('surface.3'),
      'editorSuggestWidget.border': c('border.strong'),
      'editorSuggestWidget.selectedBackground': c('surface.selected'),
      'editorSuggestWidget.highlightForeground': c('accent.text'),
      'editorError.foreground': c('diag.error'),
      'editorWarning.foreground': c('diag.warning'),
      'editorInfo.foreground': c('diag.info'),
      'editorOverviewRuler.border': '#00000000',
      'scrollbarSlider.background': c('scrollbar.thumb'),
      'scrollbarSlider.hoverBackground': c('border.strong'),
      focusBorder: '#00000000',
      'input.background': c('surface.2'),
      'list.hoverBackground': c('surface.hover'),
      'list.activeSelectionBackground': c('surface.selected'),
      'list.highlightForeground': c('accent.text'),
      // Context menu
      'menu.background': c('surface.3'),
      'menu.foreground': c('text.primary'),
      'menu.border': c('border.strong'),
      'menu.selectionBackground': c('surface.selected'),
      'menu.selectionForeground': c('text.primary'),
      'menu.separatorBackground': c('border.subtle'),
    },
  });
  m.editor.setTheme('opcode');
}

// ---------- languages ---------------------------------------------------------

interface LanguageSource {
  plugin: string;
  lang: LanguageContribution;
}

let pendingLanguages: LanguageSource[] = [];
let pendingGrammars: { plugin: string; g: GrammarContribution }[] = [];
const registered = new Set<string>();
const extensionMap = new Map<string, string>();
const filenameMap = new Map<string, string>();

/** Record plugin language contributions (applied when Monaco loads). */
export function setLanguageContributions(plugins: DiscoveredPlugin[]): void {
  pendingLanguages = plugins.flatMap((p) =>
    (p.manifest.contributes.languages ?? []).map((lang) => ({ plugin: p.manifest.id, lang })),
  );
  pendingGrammars = plugins.flatMap((p) =>
    (p.manifest.contributes.grammars ?? []).map((g) => ({ plugin: p.manifest.id, g })),
  );
  extensionMap.clear();
  filenameMap.clear();
  for (const { lang } of pendingLanguages) {
    for (const e of lang.extensions ?? []) extensionMap.set(e, lang.id); // case-sensitive first (.S vs .s)
    for (const f of lang.filenames ?? []) filenameMap.set(f.toLowerCase(), lang.id);
  }
  if (monacoInstance) applyLanguages(monacoInstance);
}

/** Language id for a path, from contributions (exact-case extension wins, e.g. `.S`). */
export function languageForPath(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const byName = filenameMap.get(name.toLowerCase());
  if (byName) return byName;
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'plaintext';
  const ext = name.slice(dot);
  return extensionMap.get(ext) ?? extensionMap.get(ext.toLowerCase()) ?? 'plaintext';
}

const BUILTIN: Record<string, () => Promise<{ conf: unknown; language: unknown }>> = {
  cpp: () => import('monaco-editor/languages/definitions/cpp/cpp.js') as never,
};

function applyLanguages(m: MonacoApi): void {
  for (const { lang } of pendingLanguages) {
    if (registered.has(lang.id)) continue;
    registered.add(lang.id);
    m.languages.register({
      id: lang.id,
      aliases: lang.aliases,
      extensions: lang.extensions,
      filenames: lang.filenames,
    });
    const pairs = [...(lang.brackets ?? []), ['"', '"'], ["'", "'"]] as [string, string][];
    m.languages.setLanguageConfiguration(lang.id, {
      comments: { lineComment: lang.lineComment, blockComment: lang.blockComment },
      brackets: lang.brackets,
      autoClosingPairs: pairs.map(([open, close]) => ({ open, close })),
      surroundingPairs: pairs.map(([open, close]) => ({ open, close })),
      ...(lang.wordPattern ? { wordPattern: new RegExp(lang.wordPattern) } : {}),
    });
  }
  for (const { plugin, g } of pendingGrammars) {
    const load = async () => {
      grammarLoaded.add(g.language);
      try {
        if (g.builtin && BUILTIN[g.builtin]) {
          const mod = await (BUILTIN[g.builtin] as () => Promise<{ conf: unknown; language: unknown }>)();
          m.languages.setMonarchTokensProvider(g.language, mod.language as never);
        } else {
          const res = await fetch(pluginUrl(plugin, g.path));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          m.languages.setMonarchTokensProvider(g.language, (await res.json()) as never);
        }
      } catch (e) {
        log.error(`grammar for '${g.language}' (${plugin}) failed: ${e instanceof Error ? e.message : e}`);
      }
    };
    // Already in use (a plugin changed its grammar and was reloaded): apply now.
    if (grammarLoaded.has(g.language)) void load();
    else m.languages.onLanguage(g.language, () => void load());
  }
}

/** Languages whose grammar was loaded at least once. */
const grammarLoaded = new Set<string>();
