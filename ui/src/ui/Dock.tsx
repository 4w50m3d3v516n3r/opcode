import { createSignal, For, type JSX, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { GroupState, ZoneId } from '../core/layout.ts';
import { dragging, layout, layoutActions, setDragging } from '../workbench/layoutStore.ts';
import { panel } from '../workbench/panels.ts';
import { Icon } from './Icon.tsx';

const MIME = 'application/x-opcode-panel';

const ZONE_LABEL: Record<ZoneId, string> = {
  left: 'Left dock',
  center: 'Documents',
  right: 'Right dock',
  bottom: 'Bottom dock',
};

function Tabs(props: { zone: ZoneId; group: GroupState }): JSX.Element {
  const [dropIndex, setDropIndex] = createSignal<number | null>(null);
  const doc = () => props.zone === 'center';

  const indexAt = (e: DragEvent) => {
    const tabs = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-tab]')];
    const i = tabs.findIndex((t) => {
      const r = t.getBoundingClientRect();
      return e.clientX < r.left + r.width / 2;
    });
    return i < 0 ? tabs.length : i;
  };

  return (
    <div
      class="dock-tabs"
      role="tablist"
      onDragOver={(e) => {
        if (!dragging()) return;
        e.preventDefault();
        setDropIndex(indexAt(e));
      }}
      onDragLeave={() => setDropIndex(null)}
      onDrop={(e) => {
        const id = e.dataTransfer?.getData(MIME);
        const at = indexAt(e);
        setDropIndex(null);
        setDragging(null);
        if (id) layoutActions.move(id, { zone: props.zone, group: props.group.id, index: at });
      }}
    >
      <For each={props.group.panels}>
        {(id, i) => {
          const p = panel(id);
          const active = () => props.group.active === id;
          return (
            // The tab role sits on the label; the close button is its sibling, so
            // no control is nested in another (screen readers, axe nested-interactive).
            <div
              data-tab
              data-panel={id}
              class="dock-tab"
              classList={{ active: active(), 'drop-before': dropIndex() === i(), dirty: !!p?.dirty?.() }}
              role="presentation"
              title={p?.tooltip ?? p?.title}
            >
              {/* The label fills the tab: it takes clicks, middle-clicks and drags. */}
              <span
                class="dock-tab-label"
                role="tab"
                tabIndex={0}
                aria-label={p?.title}
                aria-selected={active()}
                draggable={true}
                onDragStart={(e) => {
                  e.dataTransfer?.setData(MIME, id);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  setDragging(id);
                }}
                onDragEnd={() => setDragging(null)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void layoutActions.requestClose(id);
                  }
                }}
                onClick={() => layoutActions.activate(id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') layoutActions.activate(id);
                  // Keyboard users close with Delete (or Ctrl+W / Ctrl+F4); the button is for the mouse.
                  if (e.key === 'Delete') void layoutActions.requestClose(id);
                }}
              >
                <Show when={p}>{(pp) => <Icon name={pp().icon} size={doc() ? 13 : 14} />}</Show>
                <span>{p?.title ?? id}</span>
              </span>
              <button
                type="button"
                class="dock-tab-close"
                tabIndex={-1}
                aria-hidden="true"
                title={`${p?.closable ? 'Close' : 'Hide'} ${p?.title} (Delete)`}
                onClick={(e) => {
                  e.stopPropagation();
                  void layoutActions.requestClose(id);
                }}
              >
                <span class="dock-tab-dot" aria-hidden="true" />
                <Icon name="close" size={12} />
              </button>
            </div>
          );
        }}
      </For>
      <div class="dock-tabs-end" classList={{ 'drop-before': dropIndex() === props.group.panels.length }} />
    </div>
  );
}

function Group(props: { zone: ZoneId; group: GroupState; style?: JSX.CSSProperties }): JSX.Element {
  const active = () => (props.group.active ? panel(props.group.active) : undefined);
  return (
    <section
      class="dock-group"
      style={props.style}
      data-group={props.group.id}
      aria-label={active()?.title ?? ZONE_LABEL[props.zone]}
    >
      <header class="dock-header">
        <Tabs zone={props.zone} group={props.group} />
      </header>
      <div class="dock-body" role="tabpanel">
        <Show when={active()} keyed fallback={<EmptyCenter />}>
          {(p) => <Dynamic component={p.component} />}
        </Show>
      </div>
    </section>
  );
}

/** Sash between two groups of one dock: moves their border. */
function GroupSash(props: { zone: ZoneId; index: number }): JSX.Element {
  const row = props.zone === 'bottom';
  let start = 0;
  let sizes: number[] = [];
  const measure = (el: HTMLElement) =>
    [...(el.parentElement?.querySelectorAll<HTMLElement>(':scope > .dock-group') ?? [])].map((g) =>
      row ? g.getBoundingClientRect().width : g.getBoundingClientRect().height,
    );
  const weightsFor = (e: PointerEvent) => {
    const d = (row ? e.clientX : e.clientY) - start;
    const w = [...sizes];
    const a = props.index;
    const b = a + 1;
    const min = 80;
    const total = (w[a] ?? 0) + (w[b] ?? 0);
    const na = Math.max(min, Math.min(total - min, (w[a] ?? 0) + d));
    w[a] = na;
    w[b] = total - na;
    return w;
  };
  return (
    <div
      class={`sash ${row ? 'sash-v' : 'sash-h'} group-sash`}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start = row ? e.clientX : e.clientY;
        sizes = measure(e.currentTarget);
        document.documentElement.classList.add(row ? 'resizing-v' : 'resizing-h');
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) layoutActions.resizeGroups(props.zone, weightsFor(e));
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.documentElement.classList.remove('resizing-h', 'resizing-v');
        layoutActions.resizeGroups(props.zone, weightsFor(e), true);
      }}
    />
  );
}

function Zone(props: { zone: ZoneId; style?: JSX.CSSProperties }): JSX.Element {
  const z = () => layout[props.zone];
  return (
    <div class={`dock-zone dock-${props.zone}`} style={props.style} role="region" aria-label={ZONE_LABEL[props.zone]}>
      <For each={z().groups}>
        {(g, i) => (
          <>
            <Show when={i() > 0}>
              <GroupSash zone={props.zone} index={i() - 1} />
            </Show>
            <Group zone={props.zone} group={g} style={{ 'flex-grow': props.zone === 'center' ? 1 : g.weight }} />
          </>
        )}
      </For>
    </div>
  );
}

function EmptyCenter(): JSX.Element {
  return (
    <div class="empty-center">
      <svg viewBox="0 0 1024 1024" width="96" height="96" aria-hidden="true">
        <path
          d="M300 336 L496 512 L300 688"
          fill="none"
          stroke="currentColor"
          stroke-width="64"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <rect x="548" y="656" width="196" height="64" rx="32" fill="currentColor" />
      </svg>
    </div>
  );
}

function Sash(props: { zone: 'left' | 'right' | 'bottom' }): JSX.Element {
  const vertical = props.zone === 'bottom';
  let start = 0;
  let startSize = 0;
  const max = () => (vertical ? window.innerHeight * 0.75 : window.innerWidth * 0.5);
  const sizeFor = (e: PointerEvent) => {
    const d = vertical ? e.clientY - start : e.clientX - start;
    return props.zone === 'left' ? startSize + d : startSize - d;
  };
  return (
    <div
      class={`sash ${vertical ? 'sash-h' : 'sash-v'}`}
      role="separator"
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start = vertical ? e.clientY : e.clientX;
        startSize = layout[props.zone].size;
        document.documentElement.classList.add(vertical ? 'resizing-h' : 'resizing-v');
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) layoutActions.resize(props.zone, sizeFor(e), max());
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.documentElement.classList.remove('resizing-h', 'resizing-v');
        layoutActions.resize(props.zone, sizeFor(e), max(), true);
      }}
    />
  );
}

/** Dock guide shown while dragging a tab: drop on a target to dock the window there as a new group. */
function DockGuide(): JSX.Element {
  const [hover, setHover] = createSignal<ZoneId | null>(null);
  const target = (zone: ZoneId, label: string) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: drop target; the keyboard path is Window > Move Window…
    <div
      class={`guide-btn guide-${zone}`}
      classList={{ hover: hover() === zone }}
      onDragOver={(e) => {
        e.preventDefault();
        setHover(zone);
      }}
      onDragLeave={() => setHover(null)}
      onDrop={(e) => {
        e.preventDefault();
        const id = e.dataTransfer?.getData(MIME);
        setHover(null);
        setDragging(null);
        if (id) layoutActions.move(id, { zone, newGroup: true });
      }}
      title={`Dock ${label}`}
    >
      <span class="guide-glyph" />
    </div>
  );
  return (
    <div class="dock-guide-layer">
      <Show when={hover()}>{(z) => <div class={`guide-preview preview-${z()}`} />}</Show>
      <div class="dock-guide">
        {target('left', 'left')}
        {target('center', 'as a document')}
        {target('right', 'right')}
        {target('bottom', 'bottom')}
      </div>
    </div>
  );
}

export function Workbench(): JSX.Element {
  const shown = (z: ZoneId) => layout[z].visible && layout[z].groups.length > 0;
  return (
    <div class="workbench" classList={{ dragging: !!dragging() }}>
      <Show when={shown('left')}>
        <Zone zone="left" style={{ width: `${layout.left.size}px` }} />
        <Sash zone="left" />
      </Show>
      <div class="wb-main">
        <Zone zone="center" />
        <Show when={shown('bottom')}>
          <Sash zone="bottom" />
          <Zone zone="bottom" style={{ height: `${layout.bottom.size}px` }} />
        </Show>
      </div>
      <Show when={shown('right')}>
        <Sash zone="right" />
        <Zone zone="right" style={{ width: `${layout.right.size}px` }} />
      </Show>
      <Show when={dragging()}>
        <DockGuide />
      </Show>
    </div>
  );
}
