import type { JSX } from 'solid-js';
import { DebugToolbar } from './debug/DebugToolbar.tsx';
import { CommandPalette } from './ui/CommandPalette.tsx';
import { Workbench } from './ui/Dock.tsx';
import { Notifications } from './ui/Notifications.tsx';
import { StatusBar } from './ui/StatusBar.tsx';
import { TitleBar } from './ui/TitleBar.tsx';

export function App(props: { version: string }): JSX.Element {
  return (
    <div class="app">
      <TitleBar />
      <DebugToolbar />
      <Workbench />
      <StatusBar version={props.version} />
      <CommandPalette />
      <Notifications />
    </div>
  );
}
