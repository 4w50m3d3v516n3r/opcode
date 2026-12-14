import { For, type JSX, Show } from 'solid-js';
import { dismiss, toasts } from '../core/notifications.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from './Icon.tsx';

export function Notifications(): JSX.Element {
  return (
    <div class="toasts" aria-live="polite">
      <For each={toasts}>
        {(t) => (
          <div class={`toast toast-${t.severity}`} role={t.severity === 'error' ? 'alert' : 'status'}>
            <Icon name={t.severity} size={16} class="toast-icon" />
            <div class="toast-body">
              <div class="toast-msg">{t.message}</div>
              <Show when={t.detail}>
                <div class="toast-detail">{t.detail}</div>
              </Show>
              <Show when={t.source}>
                <div class="toast-source">{t.source}</div>
              </Show>
            </div>
            <button type="button" class="icon-btn" aria-label={tr('Dismiss')} onClick={() => dismiss(t.id)}>
              <Icon name="close" size={13} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}
