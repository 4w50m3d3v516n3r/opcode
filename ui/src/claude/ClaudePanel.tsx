/** The Claude panel (spec section 10): Claude Code sessions with their
 *  transcript, approvals, and — for plugin sessions — the generated files
 *  and Keep / Revise / Discard. */

import { createEffect, createResource, createSignal, For, type JSX, on, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { mark, tr, trx } from '../i18n/i18n.ts';
import { pluginHost } from '../plugins/host.ts';
import { Icon } from '../ui/Icon.tsx';
import { showInputBox } from '../workbench/palette.ts';
import { type ClaudeStatus, claudeApi } from './api.ts';
import { hunks, lineDiff } from './diff.ts';
import {
  claude,
  decide,
  type Entry,
  type Session,
  send,
  session,
  setActive,
  setOutcome,
  stop,
  stopAndWait,
} from './session.ts';

const STATUS: Record<Session['status'], string> = {
  starting: mark('Starting…'),
  working: mark('Working…'),
  idle: mark('idle'),
  ended: mark('ended'),
  failed: mark('failed'),
};

function brief(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  const o = v as Record<string, unknown>;
  for (const k of ['file_path', 'path', 'command', 'id', 'pattern', 'url', 'description'])
    if (typeof o[k] === 'string') return String(o[k]);
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

function EntryView(props: { e: Entry }): JSX.Element {
  const e = props.e;
  switch (e.kind) {
    case 'user':
      return (
        <div class="cl-msg cl-user">
          <pre>{e.text}</pre>
        </div>
      );
    case 'assistant':
      return (
        <div class="cl-msg cl-assistant">
          <pre>{e.text}</pre>
        </div>
      );
    case 'note':
      return <div class={`cl-note cl-${e.tone ?? 'info'}`}>{e.text}</div>;
    case 'tool':
      return (
        <details class="cl-tool" classList={{ 'cl-tool-error': e.isError }} data-tool={e.name}>
          <summary>
            <span class="cl-tool-name">{e.name.replace(/^mcp__opcode__/, 'opcode: ')}</span>
            <span class="cl-tool-brief">{brief(e.input)}</span>
            <Show when={e.result === undefined}>
              <span class="spinner" />
            </Show>
          </summary>
          <pre class="cl-tool-io">{JSON.stringify(e.input, null, 1)}</pre>
          <Show when={e.result !== undefined}>
            <pre class="cl-tool-io">{e.result}</pre>
          </Show>
        </details>
      );
    case 'approval':
      return (
        <div class="cl-approval" data-approval={e.tool} data-state={e.state}>
          <div>
            <Icon name="warning" size={14} />{' '}
            {trx('Claude wants to use {0}', <code>{e.tool.replace(/^mcp__opcode__/, 'opcode: ')}</code>)}
          </div>
          <pre class="cl-tool-io">{brief(e.input)}</pre>
          <Show
            when={e.state === 'pending'}
            fallback={
              <span class="muted small">
                {e.state === 'allowed' ? tr('allowed') : e.state === 'denied' ? tr('denied') : e.state}
              </span>
            }
          >
            <div class="row-gap">
              <button type="button" class="btn-primary" data-action="allow" onClick={() => decide(e.callId, 'allow')}>
                {tr('Allow')}
              </button>
              <button
                type="button"
                class="btn-ghost"
                data-action="allow-session"
                onClick={() => decide(e.callId, 'allow-session')}
              >
                {tr('Allow for this session')}
              </button>
              <button type="button" class="btn-ghost" data-action="deny" onClick={() => decide(e.callId, 'deny')}>
                {tr('Deny')}
              </button>
            </div>
          </Show>
        </div>
      );
  }
}

function FilesView(props: { plugin: string; tick: number }): JSX.Element {
  const [files] = createResource(
    () => ({ id: props.plugin, t: props.tick }),
    ({ id }) => ipc.pluginDevFiles(id).catch(() => null),
  );
  const [open, setOpen] = createSignal<string | null>(null);
  return (
    <div class="cl-files" data-files>
      <For each={files()?.files ?? []}>
        {(f) => {
          const status = f.original === null ? 'new' : f.original === f.text ? 'unchanged' : 'changed';
          return (
            <div class="cl-file">
              <button
                type="button"
                class="link-btn"
                data-file={f.path}
                onClick={() => setOpen(open() === f.path ? null : f.path)}
              >
                {f.path}
              </button>
              <span class={`pill cl-file-${status}`}>{status}</span>
              <Show when={open() === f.path}>
                <pre class="diff">
                  <For each={hunks(lineDiff(f.original ?? '', f.text))}>
                    {(l) => (
                      <div
                        class={
                          l.op === '+'
                            ? 'diff-add'
                            : l.op === '-'
                              ? 'diff-del'
                              : l.op === '…'
                                ? 'diff-hunk'
                                : 'diff-ctx'
                        }
                      >
                        {l.op === '…' ? `… ${l.text}` : `${l.op} ${l.text}`}
                      </div>
                    )}
                  </For>
                </pre>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}

export function ClaudePanel(): JSX.Element {
  const [status, { refetch }] = createResource(() => claudeApi.status().catch((): ClaudeStatus => ({ found: false })));
  const [text, setText] = createSignal('');
  const [tab, setTab] = createSignal<'chat' | 'files'>('chat');
  const current = () => session(claude.active);
  let scroller: HTMLDivElement | undefined;
  createEffect(
    on(
      () => [current()?.entries.length, current()?.partial],
      () => queueMicrotask(() => scroller?.scrollTo({ top: scroller.scrollHeight })),
    ),
  );
  const submit = () => {
    const s = current();
    const t = text().trim();
    if (!s || !t) return;
    setText('');
    void send(s.id, t);
  };
  const keep = async () => {
    const s = current();
    if (!s?.plugin) return;
    try {
      // Claude Code runs in the workspace folder: end it before moving the folder.
      await stopAndWait(s.id);
      await ipc.pluginDevKeep(s.plugin);
      setOutcome(s.id, 'kept');
      notify({ message: tr('Kept {0}', s.plugin), detail: tr('It is now an installed plugin.'), severity: 'success' });
    } catch (e) {
      notify({ message: tr('Keep failed'), detail: String(e), severity: 'error' });
    }
  };
  const revise = async () => {
    const s = current();
    if (!s) return;
    const feedback = await showInputBox({ prompt: tr('What should Claude change?') });
    if (feedback) await send(s.id, `Please revise the plugin: ${feedback}`);
  };
  const discard = async () => {
    const s = current();
    if (!s?.plugin) return;
    await stopAndWait(s.id);
    await pluginHost.deactivate(s.plugin).catch(() => {});
    try {
      await ipc.pluginDevDiscard(s.plugin);
      setOutcome(s.id, 'discarded');
      notify({ message: tr('Discarded {0}', s.plugin), severity: 'info' });
    } catch (e) {
      notify({ message: tr('Discard failed'), detail: String(e), severity: 'error' });
    }
  };
  return (
    <div class="claude-panel">
      <div class="panel-toolbar">
        <Show when={claude.sessions.length} fallback={<span class="panel-caption">Claude</span>}>
          <select
            class="select cl-sessions"
            value={claude.active ?? ''}
            onChange={(e) => setActive(e.currentTarget.value)}
            aria-label={tr('Session')}
          >
            <For each={claude.sessions}>{(s) => <option value={s.id}>{s.title}</option>}</For>
          </select>
        </Show>
        <span class="bl-spacer" />
        <button
          type="button"
          class="icon-btn"
          title={tr('New Plugin with Claude')}
          aria-label={tr('New Plugin with Claude')}
          onClick={() => run('claude.newPlugin')}
        >
          <Icon name="plugins" size={14} />
        </button>
        <button
          type="button"
          class="icon-btn"
          title={tr('New chat')}
          aria-label={tr('New chat')}
          onClick={() => run('claude.newChat')}
        >
          <Icon name="newFile" size={14} />
        </button>
      </div>
      <Show when={status() && !status()?.found}>
        <div class="cl-setup" data-claude-missing>
          <p>{tr('Claude Code is not installed. Opcode uses your own Claude Code; it never sees your credentials.')}</p>
          <div class="row-gap">
            <button type="button" class="btn-primary" onClick={() => run('claude.install')}>
              {tr('Install Claude Code')}
            </button>
            <button type="button" class="btn-ghost" onClick={() => void refetch()}>
              {tr('Check again')}
            </button>
          </div>
        </div>
      </Show>
      <Show when={status()?.missingFlags?.length}>
        <p class="cl-note cl-error">
          {tr(
            'This Claude Code ({0}) lacks {1}. Update it with "claude update".',
            status()?.version,
            status()?.missingFlags?.join(', '),
          )}
        </p>
      </Show>
      <Show
        when={current()}
        fallback={
          <div class="cl-empty muted">
            <p>{tr('Ask Claude about your code, a compiler error or a crash, or let it build a plugin.')}</p>
            <Show when={status()?.found}>
              <p class="small">
                {status()?.version} · <code>{status()?.path}</code>
              </p>
            </Show>
          </div>
        }
      >
        {(s) => (
          <>
            <div class="cl-head" data-session-status={s().status}>
              <span class={`cl-dot cl-${s().status}`} />
              <span>{tr(STATUS[s().status])}</span>
              <Show when={s().model}>
                <span class="muted small">{s().model}</span>
              </Show>
              <Show when={s().costUsd}>
                <span class="muted small">${s().costUsd.toFixed(3)}</span>
              </Show>
              <span class="bl-spacer" />
              <Show when={s().status === 'working' || s().status === 'starting'}>
                <button type="button" class="btn-ghost" onClick={() => void stop(s().id)} data-action="stop">
                  {tr('Stop')}
                </button>
              </Show>
            </div>
            <Show when={s().kind === 'plugin'}>
              <div class="bl-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab() === 'chat'}
                  classList={{ active: tab() === 'chat' }}
                  onClick={() => setTab('chat')}
                >
                  {tr('Progress')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab() === 'files'}
                  classList={{ active: tab() === 'files' }}
                  onClick={() => setTab('files')}
                  data-tab="files"
                >
                  {tr('Files')}
                </button>
              </div>
            </Show>
            <Show
              when={tab() === 'chat' || s().kind !== 'plugin'}
              fallback={<FilesView plugin={s().plugin as string} tick={s().entries.length} />}
            >
              <div class="cl-transcript" ref={scroller} data-transcript>
                <For each={s().entries}>{(e) => <EntryView e={e} />}</For>
                <Show when={s().partial}>
                  <div class="cl-msg cl-assistant cl-partial">
                    <pre>{s().partial}</pre>
                  </div>
                </Show>
              </div>
            </Show>
            <Show when={s().kind === 'plugin' && !s().outcome}>
              <div class="cl-outcome row-gap">
                <span class="muted small">{trx('Try {0} live, then:', <code>{s().plugin}</code>)}</span>
                <span class="bl-spacer" />
                <button
                  type="button"
                  class="btn-primary"
                  data-action="keep"
                  disabled={s().status === 'working'}
                  onClick={() => void keep()}
                >
                  {tr('Keep')}
                </button>
                <button type="button" class="btn-ghost" data-action="revise" onClick={() => void revise()}>
                  {tr('Revise')}
                </button>
                <button type="button" class="btn-ghost" data-action="discard" onClick={() => void discard()}>
                  {tr('Discard')}
                </button>
              </div>
            </Show>
            <Show when={s().outcome}>
              <p class="cl-note cl-success">
                {s().outcome === 'kept' ? tr('The plugin was kept.') : tr('The plugin was discarded.')}
              </p>
            </Show>
            <form
              class="cl-input"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <textarea
                class="input"
                rows={3}
                placeholder={
                  s().status === 'ended' ? tr('This session has ended.') : tr('Message Claude (Ctrl+Enter sends)')
                }
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.ctrlKey) {
                    e.preventDefault();
                    submit();
                  }
                }}
                disabled={s().status === 'ended' || s().status === 'failed'}
                data-field="claude-input"
              />
              <button type="submit" class="btn-primary" disabled={!text().trim()}>
                {tr('Send')}
              </button>
            </form>
          </>
        )}
      </Show>
    </div>
  );
}
