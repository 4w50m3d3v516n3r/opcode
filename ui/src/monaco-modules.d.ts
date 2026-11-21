// Monaco ships some ESM entry points without typings.
declare module 'monaco-editor/languages/definitions/cpp/cpp.js' {
  export const conf: unknown;
  export const language: unknown;
}
declare module 'monaco-editor/features/register.all.js';
