/** Package service IPC (spec section 8, ADR-012). */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type Source = 'msys2' | 'vcpkg';

export interface Row {
  source: Source;
  package: string;
  name: string;
  description: string;
  version: string;
  installed: boolean;
  catalogId?: string;
  heavy: boolean;
  license?: string;
}

export interface SearchResult {
  rows: Row[];
  warnings: string[];
  vcpkg: { installed: boolean; root: string };
  msys2: boolean;
  arch: string;
}

export interface Info {
  source: Source;
  package: string;
  version: string;
  description: string;
  license: string;
  homepage: string;
  dependencies: string[];
  installSize: string;
  downloadSize?: string;
  supports?: string;
  installed: boolean;
}

export interface CatalogEntry {
  id: string;
  title: string;
  description: string;
  msys2?: string;
  vcpkg?: string;
  license: string;
  heavy: boolean;
  tags: string[];
  msys2Package: string | null;
  source: Source | '';
}

export interface PlanItem {
  source: Source | 'catalog' | 'asm' | 'manual';
  package?: string;
  catalogId?: string;
  version?: string;
  kind?: 'include' | 'library';
}

export interface FileChange {
  path: string;
  oldText: string | null;
  newText: string;
  diff: string;
}

export interface Plan {
  root: string;
  target: string;
  files: FileChange[];
  dependencies: { name: string; source: Source; package: string }[];
  asmPackages: { name: string; version: string }[];
  notes: string[];
  alternatives: [string, string[]][];
  install: string[];
}

export interface AsmEntry {
  name: string;
  version: string;
  description: string;
  assembler: string;
  syntax?: string;
  arch: string[];
  license: string;
  homepage: string;
  include: string[];
  usage: string;
  verified?: { assembler: string; linker: string; date: string } | null;
  unvetted?: boolean;
  installed?: boolean;
}

export interface GithubRepo {
  fullName: string;
  description: string;
  url: string;
  stars: number;
  license: string | null;
  defaultBranch: string;
  pushedAt: string;
  language: string;
}

export interface TargetUsage {
  name: string;
  kind: string;
  languages: string[];
  includes: { path: string; system: boolean; origin: string }[];
  defines: string[];
  libraries: { item: string; origin: string }[];
}

export const packagesApi = {
  search: (query: string, source: 'all' | Source = 'all') =>
    invoke<SearchResult>('packages_search', { args: { query, source } }),
  info: (source: Source, pkg: string) => invoke<Info>('packages_info', { args: { source, package: pkg } }),
  catalog: () => invoke<{ entries: CatalogEntry[]; vcpkg: boolean; arch: string }>('packages_catalog'),
  plan: (root: string, items: PlanItem[], target?: string) =>
    invoke<Plan>('packages_plan', { args: { root, target, items } }),
  apply: (plan: Plan) => invoke<{ written: string[] }>('packages_apply', { plan }),
  restore: (root: string) =>
    invoke<{ msys2Missing: string[]; asmInstalled: string[]; errors: string[]; vcpkg: number }>('packages_restore', {
      root,
    }),
  asmSearch: (query: string, assembler?: string) =>
    invoke<{ rows: AsmEntry[]; store: string }>('packages_asm_search', { args: { query, assembler } }),
  asmInstall: (name: string, version?: string) => invoke<AsmEntry>('packages_asm_install', { args: { name, version } }),
  githubSearch: (query: string) => invoke<GithubRepo[]>('packages_github_search', { query }),
  githubInstall: (fullName: string) => invoke<AsmEntry>('packages_github_install', { fullName }),
  vcpkgSetup: () => invoke<{ root: string; already: boolean }>('packages_vcpkg_setup'),
  targetUsage: (root: string, buildDir: string) =>
    invoke<{ targets: TargetUsage[] }>('packages_target_usage', { args: { root, buildDir } }),
  onProgress: (cb: (line: string) => void): Promise<UnlistenFn> =>
    listen<{ line: string }>('packages://progress', (e) => cb(e.payload.line)),
};
