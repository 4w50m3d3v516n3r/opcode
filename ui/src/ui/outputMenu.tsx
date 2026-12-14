/** Context menu of the panels that show output: copy the selection, clear. */
import { createSignal, type JSX, Show } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { PopupMenu } from './Menu.tsx';

export interface OutputMenu {
  onContextMenu: (e: MouseEvent) => void;
  /** To place in the panel. */
  view: () => JSX.Element;
}

export function createOutputMenu(
  label: string,
  clearCommand: string,
  selection: () => string = () => window.getSelection()?.toString() ?? '',
): OutputMenu {
  const [at, setAt] = createSignal<{ x: number; y: number; text: string } | null>(null);
  return {
    onContextMenu: (e) => {
      e.preventDefault();
      // Kept now: opening the menu may take the selection away.
      setAt({ x: e.clientX, y: e.clientY, text: selection() });
    },
    view: () => (
      <Show when={at()} keyed>
        {(m) => (
          <PopupMenu
            items={[
              {
                label: tr('&Copy'),
                command: 'edit.copyText',
                args: { text: m.text },
                key: 'ctrl+c',
                enabled: () => !!m.text,
              },
              { kind: 'separator' },
              { label: tr('C&lear'), command: clearCommand },
            ]}
            x={m.x}
            y={m.y}
            label={label}
            onClose={(reason) => {
              if (reason !== 'left' && reason !== 'right') setAt(null);
            }}
          />
        )}
      </Show>
    ),
  };
}
