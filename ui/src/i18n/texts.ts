/**
 * The texts of the interface, read from the sources: what i18n.test.ts holds
 * the German dictionary against. Not part of the app.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { sectionOf, titleOf } from '../core/settingNames.ts';

export interface Text {
  text: string;
  /** File and line. */
  at: string;
}

const CALLS = new Set(['tr', 'trx', 'mark']);
/** The helpers of the menus translate their first argument. */
const MENU_CALLS = new Set(['cmd', 'editor', 'showWindow']);
const ATTRIBUTES = new Set(['title', 'aria-label', 'placeholder', 'label', 'text', 'alt']);
const PROPERTIES = new Set(['message', 'detail', 'title', 'placeholder', 'prompt', 'label']);
/** Names and units, the same in every language. */
const NAMES = new Set(
  'opcode Opcode C NASM GAS MSYS2 vcpkg const noexcept [[nodiscard]] Alt+A Alt+R asm Intel AT&T (gdb) .seh_* .pdata/.xdata keyboard.bindings GitHub Claude English Deutsch'.split(
    ' ',
  ),
);

const words = (s: string) => /[A-Za-z]{2}/.test(s) && !NAMES.has(s.trim());

export function scan(root: string): { texts: Text[]; problems: string[] } {
  const texts: Text[] = [];
  const problems: string[] = [];
  const dir = join(root, 'ui/src');
  for (const name of (readdirSync(dir, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/'))) {
    if (!/\.tsx?$/.test(name) || /\.test\.|\.d\.ts$|^i18n\//.test(name)) continue;
    const src = ts.createSourceFile(
      name,
      readFileSync(join(dir, name), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const at = (n: ts.Node) => `${name}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const add = (n: ts.Node) => {
      if (ts.isStringLiteralLike(n)) texts.push({ text: n.text, at: at(n) });
      else if (ts.isConditionalExpression(n)) {
        add(n.whenTrue);
        add(n.whenFalse);
      }
    };
    const inFunction = (n: ts.Node): boolean => !!n.parent && (ts.isFunctionLike(n.parent) || inFunction(n.parent));
    const visit = (n: ts.Node): void => {
      if (ts.isJsxText(n) && words(n.text)) problems.push(`${at(n)}: '${n.text.trim()}' is not translated`);
      if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer))
        if (ATTRIBUTES.has(n.name.getText()) && words(n.initializer.text))
          problems.push(`${at(n)}: ${n.name.getText()}="${n.initializer.text}" is not translated`);
      if (ts.isCallExpression(n)) {
        const f = n.expression.getText();
        if (CALLS.has(f) && n.arguments[0]) add(n.arguments[0]);
        if (f === 'trn') n.arguments.slice(1, 3).forEach(add);
        if (MENU_CALLS.has(f) && name === 'workbench/menus.ts' && n.arguments[0]) add(n.arguments[0]);
        if (['tr', 'trn', 'trx'].includes(f) && !inFunction(n))
          problems.push(`${at(n)}: ${f}() runs at import, before the language is known: use mark()`);
      }
      if (ts.isObjectLiteralExpression(n)) {
        const prop = (key: string) =>
          n.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === key);
        // A command's title and category, a window's title: translated where they show.
        if (prop('handler') || (prop('component') && prop('icon'))) {
          for (const key of ['title', 'category']) if (prop(key)) add(prop(key)!.initializer);
        } else if (inFunction(n))
          for (const key of PROPERTIES) {
            const v = prop(key)?.initializer;
            if (
              v &&
              (ts.isStringLiteral(v) || ts.isTemplateExpression(v)) &&
              !/\btrn?\(/.test(v.getText()) &&
              /[A-Za-z]{2}/.test(v.getText().replace(/\$\{[^}]*\}|&/g, ''))
            )
              if (!/mcpTools|lsp\/client/.test(name)) problems.push(`${at(v)}: ${v.getText()} is not translated`);
          }
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }

  const settings = (schema: Record<string, { description?: string; 'x-hidden'?: boolean }>, from: string) => {
    for (const [key, s] of Object.entries(schema)) {
      if (s['x-hidden']) continue;
      for (const text of [s.description, titleOf(key), sectionOf(key)]) if (text) texts.push({ text, at: from });
    }
  };
  const rust = readFileSync(join(root, 'core/opcode-core/src/settings.rs'), 'utf8');
  const json = /json!\((\{[\s\S]*?\n {4}\})\);/.exec(rust);
  if (!json?.[1]) throw new Error('no schema in settings.rs');
  settings(JSON.parse(json[1]), 'settings.rs');

  for (const id of readdirSync(join(root, 'plugins'))) {
    const file = join(root, 'plugins', id, 'plugin.json');
    if (!existsSync(file)) continue;
    const m = JSON.parse(readFileSync(file, 'utf8'));
    const from = `plugins/${id}`;
    const c = m.contributes ?? {};
    texts.push({ text: m.description, at: from });
    for (const x of c.commands ?? []) texts.push({ text: x.title, at: from }, { text: x.category ?? m.name, at: from });
    for (const x of c.panels ?? []) texts.push({ text: x.title, at: from });
    for (const x of c.templates ?? []) {
      texts.push({ text: x.name, at: from }, { text: x.description, at: from }, { text: x.category, at: from });
      for (const p of x.parameters ?? []) if (p.label) texts.push({ text: p.label, at: from });
    }
    for (const x of c.toolchains ?? []) for (const p of x.probes ?? []) texts.push({ text: p.title, at: from });
    for (const x of c.packages ?? []) texts.push({ text: x.description, at: from });
    settings(c.configuration?.properties ?? c.configuration ?? {}, from);
  }
  return { texts: texts.filter((t) => t.text), problems };
}
