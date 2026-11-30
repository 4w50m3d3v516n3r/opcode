import { createSignal, For, type JSX, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { ZoneId } from '../core/layout.ts';
import { dragging, layout, layoutActions, setDragging } from '../workbench/layoutStore.ts';
import { panel } from '../workbench/panels.ts';
import { ActivityBar } from './ActivityBar.tsx';
import { Icon } from './Icon.tsx';

const MIME = 'application/x-opcode-panel';

function Tabs(props: { zone: ZoneId }): JSX.Element {
  const [dropIndex, setDropIndex] = createSignal<number | null>(null);
  const z = () => layout[props.zone];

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
        if (id) layoutActions.move(id, props.zone, at);
      }}
    >
      <For each={z().panels}>
        {(id, i) => {
          const p = panel(id);
          return (
            // The tab role sits on the label; the close button is its sibling, so
            // no control is nested in another (screen readers, axe nested-interactive).
            <div
              data-tab
              class="dock-tab"
              classList={{ active: z().active === id, 'drop-before': dropIndex() === i(), dirty: !!p?.dirty?.() }}
              role="presentation"
              title={p?.tooltip ?? p?.title}
            >
              {/* The label fills the tab: it takes clicks, middle-clicks and drags. */}
              <span
                class="dock-tab-label"
                role="tab"
                tabIndex={0}
                aria-label={p?.title}
                aria-selected={z().active === id}
                draggable={true}
                onDragStart={(e) => {
                  e.dataTransfer?.setData(MIME, id);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  setDragging(id);
                }}
                onDragEnd={() => setDragging(null)}
                onMouseDown={(e) => {
                  if (e.button === 1 && p?.closable) {
                    e.preventDefault();
                    void layoutActions.requestClose(id);
                  }
                }}
                onClick={() => layoutActions.activate(props.zone, id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') layoutActions.activate(props.zone, id);
                  // Keyboard users close with Delete (or Ctrl+W); the button is for the mouse.
                  if (e.key === 'Delete' && p?.closable) void layoutActions.requestClose(id);
                }}
              >
                <Show when={p}>{(pp) => <Icon name={pp().icon} size={props.zone === 'center' ? 13 : 15} />}</Show>
                <Show when={props.zone === 'center' || z().active === id}>
                  <span>{p?.title ?? id}</span>
                </Show>
              </span>
              <Show when={p?.closable}>
                <button
                  type="button"
                  class="dock-tab-close"
                  tabIndex={-1}
                  aria-hidden="true"
                  title={`Close ${p?.title} (Delete)`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void layoutActions.requestClose(id);
                  }}
                >
                  <span class="dock-tab-dot" aria-hidden="true" />
                  <Icon name="close" size={12} />
                </button>
              </Show>
            </div>
          );
        }}
      </For>
      <div class="dock-tabs-end" classList={{ 'drop-before': dropIndex() === z().panels.length }} />
    </div>
  );
}

function Zone(props: { zone: ZoneId; style?: JSX.CSSProperties }): JSX.Element {
  const z = () => layout[props.zone];
  const active = () => (z().active ? panel(z().active as string) : undefined);
  return (
    <section class={`dock-zone dock-${props.zone}`} style={props.style} aria-label={`${props.zone} dock`}>
      <header class="dock-header">
        <Tabs zone={props.zone} />
        <Show when={props.zone !== 'center'}>
          <button
            type="button"
            class="icon-btn dock-hide"
            title="Hide"
            aria-label={`Hide ${props.zone} dock`}
            onClick={() => layoutActions.toggle(props.zone)}
          >
            <Icon name="close" size={13} />
          </button>
        </Show>
      </header>
      <div class="dock-body" role="tabpanel">
        <Show when={active()} keyed fallback={<EmptyCenter />}>
          {(p) => <Dynamic component={p.component} />}
        </Show>
      </div>
    </section>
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

/** Dock guide shown while dragging a tab: drop on a target to move the panel there. */
function DockGuide(): JSX.Element {
  const [hover, setHover] = createSignal<ZoneId | null>(null);
  const target = (zone: ZoneId, label: string) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: drop target; the keyboard path is the "View: Move Panel…" command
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
        if (id) layoutActions.move(id, zone);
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
        {target('center', 'in editor area')}
        {target('right', 'right')}
        {target('bottom', 'bottom')}
      </div>
    </div>
  );
}

export function Workbench(): JSX.Element {
  const shown = (z: ZoneId) => layout[z].visible && layout[z].panels.length > 0;
  return (
    <div class="workbench" classList={{ dragging: !!dragging() }}>
      <ActivityBar />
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
