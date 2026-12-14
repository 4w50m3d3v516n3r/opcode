import type { JSX } from 'solid-js';

/** Hand-drawn 24px stroke icons, so there is no third-party icon license to track. */
const PATHS = {
  files: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8',
  plugins: 'M4 4h6v6H4zM4 14h6v6H4zM14 14h6v6h-6zM17 3.2l3.8 3.8-3.8 3.8-3.8-3.8z',
  debug:
    'M8 10a4 4 0 0 1 8 0v4a4 4 0 0 1-8 0zM12 10v8M4 13h4M16 13h4M5 7.5 8 9.5M19 7.5l-3 2M5 18.5l3-2M19 18.5l-3-2M10 4.5l1 1.5M14 4.5 13 6',
  packages: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  output: 'M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4',
  problems: 'M12 4l9 16H3zM12 10v4M12 17.2v.3',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  chevronDown: 'M6 9l6 6 6-6',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  minimize: 'M5 12h14',
  maximize: 'M6 6h12v12H6z',
  restore: 'M8.5 8.5h9.5v9.5H8.5zM6 15.5V6h9.5',
  command: 'M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 7.8v.3',
  warning: 'M12 4l9 16H3zM12 10v4M12 17.2v.3',
  error: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 9l6 6M15 9l-6 6',
  success: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.5l2.7 2.7L16 9.8',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.5H15',
  play: 'M7.5 5l11 7-11 7z',
  theme:
    'M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2 0-1.4-1-1.7-1-2.7 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.4 17 3 12 3zM7.5 12h.01M9.5 7.8h.01M14.5 7.8h.01M17 11.5h.01',
  layout: 'M4 5h16v14H4zM9 5v14M9 14h11',
  folder: 'M3.5 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
  newFile: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 11v6M9 14h6',
  chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  dot: 'M12 12.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z',
  // Debug toolbar
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  stop: 'M6.5 6.5h11v11h-11z',
  restart: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5V9H9',
  stepOver: 'M4 14a8 8 0 0 1 15.2-3.5M19.5 5.5v5h-5M12 18.5h.01',
  stepInto: 'M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5M12 20h.01',
  stepOut: 'M12 15.5v-11M7.5 9 12 4.5 16.5 9M12 20h.01',
  runCursor: 'M4 12h11M11 7.5l4.5 4.5-4.5 4.5M19.5 5v14',
  runNoDebug: 'M7 5l11 7-11 7zM3.5 3.5l17 17',
  attach: 'M9 15l6-6M10.5 6.5l1.8-1.8a4 4 0 0 1 5.7 5.7l-1.8 1.8M13.5 17.5l-1.8 1.8a4 4 0 0 1-5.7-5.7l1.8-1.8',
  windows: 'M4 5h16v14H4zM4 9h16M12 9v10',
  // Menus and toolbars
  check: 'M5.5 12.5l4 4 9-9',
  chevronRight: 'M9 6l6 6-6 6',
  save: 'M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM8 4v5h7V4M8 20v-6h8v6',
  saveAll: 'M7 7h9l3 3v9a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1zM10 7v4h5V7M4 16V5a1 1 0 0 1 1-1h9',
  undo: 'M9 14L4.5 9.5 9 5M4.5 9.5H15a4.5 4.5 0 0 1 0 9h-3',
  redo: 'M15 14l4.5-4.5L15 5M19.5 9.5H9a4.5 4.5 0 0 0 0 9h3',
  folderOpen: 'M3.5 18V7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1.5M3.5 18l2.6-6.6a1.5 1.5 0 0 1 1.4-.9H21l-2.8 7.5H3.5',
  build: 'M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.5-.5-.5-2.5z',
  rebuild: 'M4.5 12a7.5 7.5 0 0 1 12.8-5.3M19.5 4.5V9H15M19.5 12a7.5 7.5 0 0 1-12.8 5.3M4.5 19.5V15H9',
  clean: 'M14 4l6 6M12.5 5.5l6 6-7 7H6.5l-2-2a1.5 1.5 0 0 1 0-2.1zM9 9l6 6',
  cancel: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 8.5l7 7',
  nextStatement: 'M5 12h10M11 7.5l4.5 4.5-4.5 4.5M19 5v14',
  clearAll: 'M4 6h16M4 11h9M4 16h6M15 14l5 5M20 14l-5 5',
  trash: 'M4.5 6.5h15M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10 10.5v6M14 10.5v6',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; size?: number; class?: string; title?: string }): JSX.Element {
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: decorative unless `title` is given, in which case a <title> is rendered
    <svg
      class={`icon ${props.class ?? ''}`}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={props.title ? undefined : 'true'}
      role={props.title ? 'img' : undefined}
    >
      {props.title && <title>{props.title}</title>}
      <path d={PATHS[props.name]} />
    </svg>
  );
}

/** The Opcode mark: a prompt chevron and cursor. */
export function Logo(props: { size?: number }): JSX.Element {
  return (
    <svg class="logo" width={props.size ?? 18} height={props.size ?? 18} viewBox="0 0 1024 1024" aria-hidden="true">
      <path
        d="M300 336 L496 512 L300 688"
        fill="none"
        stroke="var(--op-accent-base)"
        stroke-width="100"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <rect class="logo-cursor" x="548" y="640" width="196" height="96" rx="48" fill="var(--op-accent-base)" />
    </svg>
  );
}
