// Monaco ships some ESM entry points without typings.
declare module 'monaco-editor/languages/definitions/cpp/cpp.js' {
  export const conf: unknown;
  export const language: unknown;
}
declare module 'monaco-editor/features/register.all.js';
declare module 'monaco-editor/base/browser/ui/hover/hoverDelegateFactory.js' {
  export function setHoverDelegateFactory(factory: (placement: string, instantHover: boolean) => unknown): void;
}
declare module 'monaco-editor/editor/standalone/browser/standaloneServices.js' {
  export const StandaloneServices: { get(id: unknown): { createInstance(ctor: unknown, ...args: unknown[]): unknown } };
}
declare module 'monaco-editor/platform/hover/browser/hover.js' {
  export const WorkbenchHoverDelegate: unknown;
}
declare module 'monaco-editor/platform/instantiation/common/instantiation.js' {
  export const IInstantiationService: unknown;
}
