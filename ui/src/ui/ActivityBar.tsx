import { For, type JSX } from 'solid-js';
import { run } from '../core/commands.ts';
import { zoneOf } from '../core/layout.ts';
import { layout, layoutActions } from '../workbench/layoutStore.ts';
import { allPanels } from '../workbench/panels.ts';
import { Icon } from './Icon.tsx';

export function ActivityBar(): JSX.Element {
  const items = () => allPanels().filter((p) => p.activity);
  const isShowing = (id: string) => {
    const z = zoneOf(layout, id);
    return !!z && layout[z].visible && layout[z].active === id;
  };
  return (
    <nav class="activitybar" aria-label="Views">
      <For each={items()}>
        {(p) => (
          <button
            type="button"
            class="ab-item"
            classList={{ active: isShowing(p.id) }}
            title={p.title}
            aria-label={p.title}
            aria-pressed={isShowing(p.id)}
            onClick={() => layoutActions.toggleActivity(p.id)}
          >
            <Icon name={p.icon} size={20} />
          </button>
        )}
      </For>
      <div class="ab-spacer" />
      <button
        type="button"
        class="ab-item"
        title="Settings"
        aria-label="Settings"
        onClick={() => run('workbench.openSettings')}
      >
        <Icon name="settings" size={20} />
      </button>
    </nav>
  );
}
