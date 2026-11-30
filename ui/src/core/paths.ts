/** Opcode's folders, from the core's bootstrap payload. */
export interface AppPaths {
  home: string;
  settingsFile: string;
  userPlugins: string;
  bundledPlugins: string;
}

let paths: AppPaths | null = null;

export function setAppPaths(p: AppPaths): void {
  paths = p;
}

export function appPaths(): AppPaths {
  if (!paths) throw new Error('app paths are not known yet');
  return paths;
}
