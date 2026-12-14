import { createSignal, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { type Doc, getDoc, openDocument } from './documents.ts';
import { attach, detach } from './editorHost.ts';

/** Editor tab body: attaches the shared editor to this tab's document. */
export function EditorView(props: { path: string }): JSX.Element {
  let host!: HTMLDivElement;
  const [error, setError] = createSignal<string | null>(null);
  let doc: Doc | undefined;
  onMount(async () => {
    try {
      doc = getDoc(props.path) ?? (await openDocument(props.path));
      await attach(host, doc);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  });
  onCleanup(() => doc && detach(host, doc));
  return (
    <div class="editor-view" ref={host}>
      <Show when={error()}>
        <div class="editor-error" role="alert">
          <strong>{tr('Cannot open this file')}</strong>
          <p>{error()}</p>
        </div>
      </Show>
    </div>
  );
}
