import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createMemo, type JSX, Show } from 'solid-js';
import { panelContent } from '../plugins/bridge.ts';

marked.setOptions({ gfm: true, breaks: false });

/** Renders a plugin-contributed panel's Markdown (sanitised; plugins never inject HTML/script). */
export function MarkdownPanel(props: { id: string; empty: string }): JSX.Element {
  const html = createMemo(() => {
    const md = panelContent[props.id];
    return md ? DOMPurify.sanitize(marked.parse(md, { async: false }) as string, { USE_PROFILES: { html: true } }) : '';
  });
  return (
    <div class="markdown-panel panel-scroll">
      <Show
        when={html()}
        fallback={
          <div class="placeholder">
            <p>{props.empty}</p>
          </div>
        }
      >
        <div class="markdown-body" innerHTML={html()} />
      </Show>
    </div>
  );
}
