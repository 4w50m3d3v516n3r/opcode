/** Package commands (spec section 8), all on the Command Bus. */

import { build } from '../build/build.ts';
import type { UiCommand } from '../core/commands.ts';
import { notify } from '../core/notifications.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { restore, setupVcpkg } from './packages.ts';

export const packageCommands: UiCommand[] = [
  {
    id: 'packages.show',
    title: 'Show Packages',
    category: 'Packages',
    handler: () => layoutActions.reveal('packages'),
  },
  {
    id: 'packages.restore',
    title: 'Restore Project Packages',
    category: 'Packages',
    description: 'Install the MSYS2 and assembly packages opcode.project.json lists (vcpkg ports build on configure).',
    handler: async () => {
      const p = build.info?.project;
      if (p?.kind !== 'cmake') {
        notify({ message: tr('Open a CMake project first.'), severity: 'info' });
        return;
      }
      await restore(p.root);
    },
  },
  {
    id: 'packages.showIncludePaths',
    title: 'Show Include Paths & Libraries',
    category: 'Packages',
    handler: () => layoutActions.reveal('include-paths'),
  },
  {
    id: 'packages.installVcpkg',
    title: 'Install vcpkg',
    category: 'Packages',
    description: 'Clone and bootstrap vcpkg into %LOCALAPPDATA%Opcode\vcpkg (or packages.vcpkgRoot).',
    handler: () => setupVcpkg(),
  },
];
