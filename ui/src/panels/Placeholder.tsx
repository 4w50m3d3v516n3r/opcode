import type { JSX } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { Icon, type IconName } from '../ui/Icon.tsx';

/** Honest empty state for views whose feature lands in a later milestone. */
export function placeholder(icon: IconName, title: string, text: string, milestone: string): () => JSX.Element {
  return () => (
    <div class="placeholder">
      <Icon name={icon} size={28} />
      <h3>{title}</h3>
      <p>{text}</p>
      <span class="pill">{tr('arrives in {0}', milestone)}</span>
    </div>
  );
}
