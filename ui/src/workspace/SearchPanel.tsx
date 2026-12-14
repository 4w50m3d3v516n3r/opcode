import { createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { ipc, type SearchFile, type SearchSummary } from '../core/ipc.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { SearchEvents } from './searchEvents.ts';
import { openFile, workspace } from './workspace.ts';

/** UTF-8 byte offset within `text` → UTF-16 column (1-based) for the editor. */
export function byteToColumn(text: string, byteOffset: number): number {
  const bytes = new TextEncoder().encode(text);
  return new TextDecoder().decode(bytes.slice(0, byteOffset)).length + 1;
}

function Toggle(props: { label: string; title: string; on: boolean; set: (v: boolean) => void }): JSX.Element {
  return (
    <button
      type="button"
      class="search-toggle"
      classList={{ on: props.on }}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.on}
      onClick={() => props.set(!props.on)}
    >
      {props.label}
    </button>
  );
}

export function SearchPanel(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [regex, setRegex] = createSignal(false);
  const [matchCase, setMatchCase] = createSignal(false);
  const [word, setWord] = createSignal(false);
  const [include, setInclude] = createSignal('');
  const [exclude, setExclude] = createSignal('');
  const [results, setResults] = createStore<{ files: SearchFile[]; collapsed: Record<string, boolean> }>({
    files: [],
    collapsed: {},
  });
  const [summary, setSummary] = createSignal<SearchSummary | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [running, setRunning] = createSignal(false);
  // Results can arrive before search_start returns the id (quick searches).
  const events = new SearchEvents<SearchFile, SearchSummary>({
    result: (file) =>
      setResults(
        'files',
        produce((f) => f.push(file)),
      ),
    done: (s, err) => {
      setRunning(false);
      setSummary(s ?? null);
      setError(err ?? null);
      setResults('files', (f) => [...f].sort((a, b) => a.rel.localeCompare(b.rel)));
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts started searches: a search_start that returns late is stale. */
  let generation = 0;
  let input!: HTMLInputElement;

  onMount(async () => {
    input?.focus();
    const offs = await Promise.all([
      ipc.onSearchResult((id, file) => events.result(id, file)),
      ipc.onSearchDone((id, s, err) => events.done(id, s, err)),
    ]);
    onCleanup(() => {
      for (const off of offs) off();
    });
  });

  const start = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (events.id) void ipc.searchCancel(events.id);
      events.reset();
      const gen = ++generation;
      setResults({ files: [], collapsed: {} });
      setSummary(null);
      setError(null);
      if (!query() || !workspace()) return;
      setRunning(true);
      try {
        const id = await ipc.searchStart({
          pattern: query(),
          regex: regex(),
          caseSensitive: matchCase(),
          wholeWord: word(),
          include: include(),
          exclude: exclude(),
        });
        if (gen !== generation) {
          void ipc.searchCancel(id); // a newer search has started meanwhile
          return;
        }
        events.follow(id);
      } catch (e) {
        if (gen !== generation) return;
        setRunning(false);
        setError(String(e));
      }
    }, 180);
  };

  const toggle = (set: (v: boolean) => void) => (v: boolean) => {
    set(v);
    start();
  };

  return (
    <div class="search-panel">
      <div class="search-form">
        <div class="search-input-row">
          <input
            ref={input}
            class="input"
            placeholder={workspace() ? tr('Search') : tr('Open a folder to search')}
            aria-label={tr('Search text')}
            disabled={!workspace()}
            value={query()}
            spellcheck={false}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              start();
            }}
          />
          <div class="search-toggles">
            <Toggle label={tr('Aa')} title={tr('Match case')} on={matchCase()} set={toggle(setMatchCase)} />
            <Toggle label={tr('ab')} title={tr('Whole word')} on={word()} set={toggle(setWord)} />
            <Toggle label=".*" title={tr('Regular expression')} on={regex()} set={toggle(setRegex)} />
          </div>
        </div>
        <input
          class="input"
          placeholder={tr('Files to include (e.g. *.asm, src/**)')}
          aria-label={tr('Files to include')}
          value={include()}
          onInput={(e) => {
            setInclude(e.currentTarget.value);
            start();
          }}
        />
        <input
          class="input"
          placeholder={tr('Files to exclude')}
          aria-label={tr('Files to exclude')}
          value={exclude()}
          onInput={(e) => {
            setExclude(e.currentTarget.value);
            start();
          }}
        />
      </div>
      <div class="search-status" role="status">
        <Show when={error()}>
          <span class="search-error">{error()}</span>
        </Show>
        <Show when={running()}>{tr('Searching…')}</Show>
        <Show when={summary()}>
          {(s) => (
            <span>
              {tr('{0} results in {1} files', s().matches, s().files)}
              {s().truncated ? ` ${tr('(limit reached)')}` : ''}
            </span>
          )}
        </Show>
      </div>
      <section class="search-results" aria-label={tr('Search results')}>
        <For each={results.files}>
          {(f) => (
            <div class="search-file">
              <button
                type="button"
                aria-expanded={!results.collapsed[f.rel]}
                class="search-file-head"
                onClick={() => setResults('collapsed', f.rel, (c) => !c)}
                title={f.path}
              >
                <span class="tree-twisty" classList={{ open: !results.collapsed[f.rel] }}>
                  <Icon name="chevronDown" size={12} />
                </span>
                <span class="search-file-name">{f.rel.split('/').pop()}</span>
                <span class="search-file-dir">{f.rel.split('/').slice(0, -1).join('/')}</span>
                <span class="search-count">{f.lines.length}</span>
              </button>
              <Show when={!results.collapsed[f.rel]}>
                <For each={f.lines}>
                  {(l) => {
                    const first = l.ranges[0] ?? [0, 0];
                    const before = new TextDecoder().decode(new TextEncoder().encode(l.text).slice(0, first[0]));
                    const hit = new TextDecoder().decode(new TextEncoder().encode(l.text).slice(first[0], first[1]));
                    const after = new TextDecoder().decode(new TextEncoder().encode(l.text).slice(first[1]));
                    return (
                      <button
                        type="button"
                        class="search-line"
                        onClick={() =>
                          openFile(f.path, {
                            line: l.line,
                            column: byteToColumn(l.text, first[0]),
                            endColumn: byteToColumn(l.text, first[1]),
                          })
                        }
                      >
                        <span class="search-lno">{l.line}</span>
                        <span class="search-text">
                          {before.trimStart().slice(-40)}
                          <mark>{hit}</mark>
                          {after}
                        </span>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </div>
          )}
        </For>
      </section>
    </div>
  );
}
