import type { JSX } from 'solid-js';
import { ChangeSignature } from './refactor/ChangeSignature.tsx';
import { ClassMembers } from './refactor/ClassMembers.tsx';
import { EncapsulateField } from './refactor/EncapsulateField.tsx';
import { IntroduceConstant } from './refactor/IntroduceConstant.tsx';
import { ParameterObject } from './refactor/ParameterObject.tsx';
import { Workbench } from './ui/Dock.tsx';
import { EditorMenu } from './ui/EditorMenu.tsx';
import { Notifications } from './ui/Notifications.tsx';
import { QuickPick } from './ui/QuickPick.tsx';
import { StatusBar } from './ui/StatusBar.tsx';
import { TitleBar } from './ui/TitleBar.tsx';
import { Toolbars } from './ui/Toolbars.tsx';

export function App(props: { version: string }): JSX.Element {
  return (
    <div class="app">
      <TitleBar />
      <Toolbars />
      <Workbench />
      <StatusBar version={props.version} />
      <EditorMenu />
      <QuickPick />
      <ChangeSignature />
      <ParameterObject />
      <EncapsulateField />
      <ClassMembers />
      <IntroduceConstant />
      <Notifications />
    </div>
  );
}
