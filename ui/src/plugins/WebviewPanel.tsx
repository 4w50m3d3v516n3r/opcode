/** A plugin's webview panel: its HTML page in a sandboxed iframe (ADR-003/013). */
import { createEffect, type JSX, on, onCleanup } from 'solid-js';
import { pluginUrl } from '../core/ipc.ts';
import { currentTheme } from '../core/theme.ts';
import { broadcastThemeToWebviews, webviewAttached, webviewDetached, webviewLoaded } from './extras.ts';

export function WebviewPanel(props: { plugin: string; panel: string; page: string; title: string }): JSX.Element {
  let el: HTMLIFrameElement | undefined;
  createEffect(on(currentTheme, () => broadcastThemeToWebviews(), { defer: true }));
  onCleanup(() => webviewDetached(props.plugin, props.panel));
  return (
    <iframe
      ref={(e) => {
        el = e;
      }}
      class="plugin-webview"
      title={props.title}
      // Scripts only: no same-origin access to Opcode, no forms, no popups.
      sandbox="allow-scripts"
      src={pluginUrl(props.plugin, props.page)}
      data-webview={`${props.plugin}:${props.panel}`}
      onLoad={() => {
        webviewAttached(props.plugin, props.panel, el?.contentWindow ?? null);
        webviewLoaded(props.plugin, props.panel);
      }}
    />
  );
}
