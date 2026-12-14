import { createMemo, For, type JSX, Match, onMount, Show, Switch } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { type EnvReport, envArch, type ProbeResult, type ToolReport, toolchainApi } from './api.ts';
import {
  applyFix,
  detect,
  installEverything,
  installMissing,
  pointToFolder,
  pointToTool,
  selectEnvironment,
  selectedReport,
  setInstallRoot,
  setPreference,
  setup,
  toggleSkip,
  validate,
} from './setup.ts';

function toolState(t: ToolReport, skipped: boolean): { label: string; cls: string } {
  if (skipped) return { label: tr('Skipped'), cls: 'skip' };
  switch (t.state) {
    case 'found':
      return { label: t.version ?? tr('Found'), cls: 'ok' };
    case 'missing':
      return { label: tr('Missing'), cls: 'missing' };
    case 'tooOld':
      return { label: tr('{0} (needs {1}+)', t.version, t.min), cls: 'broken' };
    case 'broken':
      return { label: tr('Broken'), cls: 'broken' };
  }
}

function EnvCard(props: { report: EnvReport }): JSX.Element {
  const r = () => props.report;
  const required = () => r().tools.filter((t) => t.required).length;
  return (
    <button
      type="button"
      class="env-card"
      classList={{ selected: setup.selected === r().environment.id }}
      data-env-id={r().environment.id}
      onClick={() => selectEnvironment(r().environment.id)}
    >
      <span class="env-radio" />
      <span class="env-text">
        <span class="env-label">{r().environment.label}</span>
        <span class="env-sub">
          {r().missingRequired === 0
            ? tr('All {0} tools found', required())
            : tr('{0} of {1} tools found', required() - r().missingRequired, required())}
          {r().canInstall
            ? tr(' · can install missing tools')
            : r().environment.kind === 'standalone'
              ? tr(' · standalone (no package manager)')
              : ''}
        </span>
      </span>
      <span class={`chip ${r().missingRequired === 0 ? 'ok' : 'missing'}`}>
        {r().missingRequired === 0 ? tr('Complete') : tr('{0} missing', r().missingRequired)}
      </span>
    </button>
  );
}

function ToolRow(props: { tool: ToolReport; env: EnvReport }): JSX.Element {
  const t = () => props.tool;
  const skipped = () => setup.skipped.includes(t().id);
  const st = () => toolState(t(), skipped());
  return (
    <tr data-tool={t().id} data-state={skipped() ? 'skipped' : t().state}>
      <td>
        <span class={`dot ${st().cls}`} />
      </td>
      <td class="tool-name">
        {t().name}
        <Show when={!t().required}>
          <span class="muted"> {tr('(optional)')}</span>
        </Show>
      </td>
      <td class={`tool-state ${st().cls}`}>{st().label}</td>
      <td class="tool-path" title={t().path ?? ''}>
        <Switch>
          <Match when={t().state === 'broken'}>{(t() as { reason: string }).reason}</Match>
          <Match when={t().path}>
            {t().path}
            <Show when={t().source === 'override'}>
              <span class="pill">{tr('your choice')}</span>
            </Show>
          </Match>
          <Match when={t().package && props.env.canInstall}>
            <span class="muted">{tr('package {0}', t().package)}</span>
          </Match>
        </Switch>
      </td>
      <td class="tool-actions">
        <Show when={t().state !== 'found' && !skipped()}>
          <Show when={props.env.canInstall && t().package}>
            <button
              type="button"
              class="btn-ghost"
              disabled={setup.phase !== 'idle'}
              onClick={() => installMissing([t().id])}
            >
              {t().state === 'tooOld' ? tr('Upgrade') : tr('Install')}
            </button>
          </Show>
          <button type="button" class="btn-ghost" disabled={setup.phase !== 'idle'} onClick={() => pointToTool(t().id)}>
            {tr('Point to…')}
          </button>
        </Show>
        <Show when={t().state !== 'found' || skipped()}>
          <button type="button" class="btn-link" onClick={() => toggleSkip(t().id)}>
            {skipped() ? tr('Use') : tr('Skip')}
          </button>
        </Show>
      </td>
    </tr>
  );
}

function ProbeRow(props: { id: string; title: string }): JSX.Element {
  const r = () => setup.probes[props.id];
  const result = () => (typeof r() === 'object' ? (r() as ProbeResult) : undefined);
  const stateName = () => (r() === 'running' ? 'running' : (result()?.state ?? 'pending'));
  return (
    <li class={`probe probe-${stateName()}`} data-probe={props.id} data-state={stateName()}>
      <div class="probe-head">
        <span class="probe-icon">
          <Switch fallback={<span class="dot pending" />}>
            <Match when={stateName() === 'running'}>
              <span class="spinner" />
            </Match>
            <Match when={stateName() === 'passed'}>
              <Icon name="success" size={16} />
            </Match>
            <Match when={stateName() === 'failed'}>
              <Icon name="error" size={16} />
            </Match>
            <Match when={stateName() === 'skipped'}>
              <span class="dot skip" />
            </Match>
          </Switch>
        </span>
        <span class="probe-title">{tr(props.title)}</span>
        <Show when={result()}>
          {(res) => (
            <span class="muted">
              {res().state === 'skipped' ? (res() as { reason: string }).reason : `${res().durationMs} ms`}
            </span>
          )}
        </Show>
      </div>
      <Show when={result()?.state === 'failed'}>
        <div class="probe-failure">
          <Show when={result()?.hint}>
            <p class="probe-hint">{result()?.hint}</p>
          </Show>
          <For each={result()?.steps.filter((s) => s.code !== 0 || s.timedOut || s.spawnError)}>
            {(s) => (
              <div class="probe-step">
                <div class="probe-cmd">
                  <code>{s.command}</code>
                  <button type="button" class="btn-link" onClick={() => navigator.clipboard.writeText(s.command)}>
                    {tr('Copy')}
                  </button>
                </div>
                <div class="muted">
                  {s.spawnError
                    ? tr('could not start: {0}', s.spawnError)
                    : s.timedOut
                      ? tr('timed out')
                      : tr('exit code {0}', s.code)}
                </div>
                <Show when={(s.stderr || s.stdout).trim()}>
                  <pre class="probe-output">{(s.stderr || s.stdout).trim().slice(-4000)}</pre>
                </Show>
              </div>
            )}
          </For>
          <Show when={result()?.fix}>
            {(fix) => (
              <button
                type="button"
                class="btn-primary"
                disabled={setup.phase !== 'idle'}
                onClick={() => applyFix(fix())}
              >
                <Switch>
                  <Match when={fix().kind === 'installTools'}>{tr('Install the missing tools')}</Match>
                  <Match when={fix().kind === 'pickPath'}>{tr('Choose the program…')}</Match>
                  <Match when={fix().kind === 'redetect'}>{tr('Detect again')}</Match>
                </Switch>
              </button>
            )}
          </Show>
        </div>
      </Show>
    </li>
  );
}

export function SetupWizard(): JSX.Element {
  onMount(() => {
    if (setup.reports.length === 0 && setup.phase === 'idle') void detect();
  });
  const env = createMemo(() => selectedReport());
  const probes = createMemo(() => {
    const arch = envArch(env()?.environment);
    return setup.defs.flatMap((d) => d.probes).filter((p) => !p.arch?.length || p.arch.includes(arch));
  });
  const missing = () =>
    env()?.tools.filter((t) => t.state !== 'found' && !setup.skipped.includes(t.id) && t.package) ?? [];
  const status = () => setup.status?.quick.state ?? 'notConfigured';
  const ready = () => status() === 'ready';
  const busy = () => setup.phase !== 'idle';

  return (
    <div class="setup panel-scroll">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>{tr('Toolchain Setup')}</h1>
            <p class="muted">
              {tr(
                'GCC, GAS, GDB, NASM, CMake and Ninja from MSYS2 (or a MinGW-w64 folder), checked by building, running and debugging real programs.',
              )}
            </p>
          </div>
          <span
            class={`chip big ${ready() ? 'ok' : status() === 'stale' ? 'broken' : 'missing'}`}
            data-status={status()}
          >
            {ready()
              ? tr('Ready')
              : status() === 'stale'
                ? tr('Needs re-validation')
                : status() === 'incomplete'
                  ? tr('Not ready')
                  : tr('Not configured')}
          </span>
        </header>

        {/* 1. Environment */}
        <section class="setup-card">
          <div class="setup-card-head">
            <h2>
              <span class="step-no">1</span>
              {tr('Environment')}
            </h2>
            <div class="row-gap">
              <button type="button" class="btn-ghost" disabled={busy()} onClick={() => detect()} data-action="detect">
                <Icon name="refresh" size={13} /> {tr('Detect again')}
              </button>
              <button type="button" class="btn-ghost" disabled={busy()} onClick={() => pointToFolder()}>
                <Icon name="folder" size={13} /> {tr('I have it, point to it…')}
              </button>
            </div>
          </div>
          <Show when={setup.phase === 'detecting' && setup.reports.length === 0}>
            <p class="muted">
              <span class="spinner" /> {tr('Looking for MSYS2 and MinGW-w64…')}
            </p>
          </Show>
          <Show when={setup.phase !== 'detecting' && setup.reports.length === 0}>
            <div class="setup-empty">
              <Icon name="chip" size={22} />
              <div>
                <strong>{tr('No toolchain found.')}</strong>
                <p class="muted">
                  {tr(
                    'Install MSYS2 with GCC, GDB, NASM, CMake, Ninja and clangd. No administrator rights needed; installed packages are never reinstalled.',
                  )}
                </p>
                <label class="field">
                  <span>{tr('Install location')}</span>
                  <input
                    class="input"
                    value={setup.installRoot}
                    onChange={(e) => setInstallRoot(e.currentTarget.value)}
                    spellcheck={false}
                  />
                </label>
                <button
                  type="button"
                  class="btn-primary"
                  disabled={busy()}
                  onClick={() => installEverything()}
                  data-action="install-all"
                >
                  {tr('Install automatically')}
                </button>
              </div>
            </div>
          </Show>
          <div class="env-list">
            <For each={setup.reports}>{(r) => <EnvCard report={r} />}</For>
          </div>
          <div class="setup-options">
            <label class="check">
              <input
                type="checkbox"
                checked={setup.preferences.architectures.includes('x86')}
                onChange={(e) => setPreference('architectures', e.currentTarget.checked ? ['x64', 'x86'] : ['x64'])}
              />
              {tr('Also 32-bit (x86, MSYS2 MINGW32, installed on demand)')}
            </label>
            <label class="field inline">
              <span>{tr('New GAS files use')}</span>
              <select
                class="select"
                value={setup.preferences.gasSyntax}
                onChange={(e) => setPreference('gasSyntax', e.currentTarget.value as 'intel' | 'att')}
              >
                <option value="intel">{tr('Intel syntax')}</option>
                <option value="att">{tr('AT&T syntax')}</option>
              </select>
            </label>
          </div>
        </section>

        {/* 2. Tools */}
        <Show when={env()}>
          {(e) => (
            <section class="setup-card">
              <div class="setup-card-head">
                <h2>
                  <span class="step-no">2</span>
                  {tr('Tools')}
                </h2>
                <Show when={missing().length > 0 && e().canInstall}>
                  <button
                    type="button"
                    class="btn-primary"
                    disabled={busy()}
                    onClick={() => installMissing()}
                    data-action="install-missing"
                  >
                    {tr('Install {0} missing', missing().length)}
                  </button>
                </Show>
              </div>
              <table class="tool-table">
                <tbody>
                  <For each={e().tools}>{(t) => <ToolRow tool={t} env={e()} />}</For>
                </tbody>
              </table>
            </section>
          )}
        </Show>

        {/* Install progress */}
        <Show when={setup.install}>
          {(inst) => (
            <section class="setup-card" data-install-ok={String(inst().ok)}>
              <div class="setup-card-head">
                <h2>
                  <Show
                    when={setup.phase === 'installing'}
                    fallback={<Icon name={inst().ok ? 'success' : 'error'} size={16} />}
                  >
                    <span class="spinner" />
                  </Show>
                  {tr('Installation')}
                </h2>
                <Show when={setup.phase === 'installing'}>
                  <button type="button" class="btn-ghost" onClick={() => toolchainApi.cancelInstall()}>
                    {tr('Cancel')}
                  </button>
                </Show>
              </div>
              <ul class="install-steps">
                <For each={inst().steps}>
                  {(s) => (
                    <li class={`install-step ${s.status}`}>
                      <span
                        class={`dot ${s.status === 'done' || s.status === 'skip' ? 'ok' : s.status === 'fail' ? 'broken' : 'pending'}`}
                      />
                      {tr(s.title)}
                      <span class="muted">
                        {' '}
                        {s.status === 'skip' ? `skipped: ${s.message ?? ''}` : (s.message ?? '')}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={inst().error}>
                <p class="probe-hint error">{inst().error}</p>
              </Show>
              <pre class="install-log">{inst().log.slice(-14).join('\n')}</pre>
              <Show when={inst().logFile}>
                <p class="muted small">{tr('Full log: {0}', inst().logFile)}</p>
              </Show>
            </section>
          )}
        </Show>

        {/* 3. Validation */}
        <Show when={env()}>
          <section class="setup-card">
            <div class="setup-card-head">
              <h2>
                <span class="step-no">3</span>
                {tr('Validate')}
              </h2>
              <button
                type="button"
                class="btn-primary"
                disabled={busy()}
                onClick={() => validate()}
                data-action="validate"
              >
                {setup.phase === 'validating' ? tr('Validating…') : tr('Validate')}
              </button>
            </div>
            <p class="muted small">
              {tr(
                'Builds, runs and debugs small programs in a scratch folder. Nothing is saved as ready unless every check passes or the tool was skipped.',
              )}
            </p>
            <ul class="probe-list">
              <For each={probes()}>{(p) => <ProbeRow id={p.id} title={p.title} />}</For>
            </ul>
            <Show when={setup.validated}>
              {(v) => (
                <div class={`setup-result ${v().ok ? 'ok' : 'broken'}`} data-result={v().ok ? 'ready' : 'not-ready'}>
                  <Icon name={v().ok ? 'success' : 'warning'} size={18} />
                  {v().ok
                    ? tr('Ready. Saved to {0}.', setup.status?.file ?? 'toolchains.json')
                    : tr('Not ready. Fix the problems above (or skip tools you do not need) and validate again.')}
                </div>
              )}
            </Show>
          </section>
        </Show>
      </div>
    </div>
  );
}
