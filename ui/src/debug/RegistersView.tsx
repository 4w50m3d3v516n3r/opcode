/** Registers (spec section 9): GPRs with symbols, RFLAGS decoded per flag,
 * segment and x87 registers, XMM/YMM/ZMM as lanes (i8…f64, hex), changed
 * values highlighted after each step, editable; plus the step history. */

import { createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { notify } from '../core/notifications.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { debugApi, type Register, type RegisterGroups } from './api.ts';
import { currentStop, debug, isStopped } from './session.ts';
import { createStopData } from './stopData.ts';

const LANES = [
  ['v16_int8', 'i8'],
  ['v8_int16', 'i16'],
  ['v4_int32', 'i32'],
  ['v2_int64', 'i64'],
  ['v4_float', 'f32'],
  ['v2_double', 'f64'],
  ['hex', 'hex'],
] as const;

type Lane = (typeof LANES)[number][0];

const GROUP_TITLES: Record<string, string> = {
  general: mark('General purpose'),
  float: mark('x87 / FPU'),
  vector: mark('SIMD (SSE/AVX)'),
  system: mark('System'),
};

function hexLanes(r: Register): string[] {
  const bytes = r.lanes?.v16_int8 ?? r.lanes?.v32_int8 ?? r.lanes?.v64_int8;
  if (!bytes) return [];
  // Little-endian bytes → 32-bit hex lanes, highest lane first like a debugger shows it.
  const words: string[] = [];
  for (let i = 0; i + 3 < bytes.length; i += 4) {
    let v = 0;
    for (let k = 3; k >= 0; k--) v = v * 256 + ((Number(bytes[i + k]) + 256) % 256);
    words.push(v.toString(16).padStart(8, '0'));
  }
  return words.reverse();
}

function laneValues(r: Register, lane: Lane): string[] {
  if (lane === 'hex') return hexLanes(r);
  const ymm = r.size > 16;
  const key = ymm ? lane.replace(/^v(\d+)_/, (_, n) => `v${Number(n) * (r.size / 16)}_`) : lane;
  const vals = r.lanes?.[key] ?? r.lanes?.[lane];
  return (vals ?? []).map(String);
}

async function editRegister(name: string, current: string, lane?: { lane: string; index: number }): Promise<void> {
  const { showInputBox } = await import('../workbench/palette.ts');
  const v = await showInputBox({
    prompt: lane
      ? tr('New value for {0}.{1}[{2}]', name, lane.lane, lane.index)
      : tr('New value for {0} (number or expression)', name),
    value: current,
  });
  if (v === undefined || !v.trim()) return;
  try {
    await debugApi.request('opcode/setRegister', { name, value: v.trim(), lane: lane?.lane, index: lane?.index });
    bump();
  } catch (e) {
    notify({ message: tr('Could not set {0}', name), detail: String(e), severity: 'error' });
  }
}

const [refresh, setRefresh] = createSignal(0);
const bump = () => setRefresh((n) => n + 1);

function Flags(props: { r: Register; changed: boolean }): JSX.Element {
  return (
    <div class="reg-row" classList={{ changed: props.changed }} data-reg={props.r.name}>
      <span class="reg-name">{props.r.name}</span>
      <button
        type="button"
        class="reg-value reg-edit mono"
        title={tr('Double-click or Enter to edit')}
        onDblClick={() => void editRegister(props.r.name, props.r.value)}
        onKeyDown={(e) => e.key === 'Enter' && void editRegister(props.r.name, props.r.value)}
      >
        {props.r.value}
      </button>
      <span class="reg-flags">
        <For each={Object.entries(props.r.flags ?? {})}>
          {([f, v]) => (
            <span class="reg-flag" classList={{ on: v === 1 }} title={`${f} = ${v}`}>
              {f}
            </span>
          )}
        </For>
      </span>
    </div>
  );
}

function Vector(props: { r: Register; lane: Lane; changed: boolean }): JSX.Element {
  const vals = () => laneValues(props.r, props.lane);
  return (
    <div class="reg-row reg-vector" classList={{ changed: props.changed }} data-reg={props.r.name}>
      <span class="reg-name">{props.r.name}</span>
      <span class="reg-lanes mono">
        <For each={vals()}>
          {(v, i) => (
            <button
              type="button"
              class="reg-lane reg-edit"
              title={`${props.r.name}.${props.lane}[${i()}]`}
              onDblClick={() =>
                props.lane !== 'hex' && void editRegister(props.r.name, v, { lane: props.lane, index: i() })
              }
              onKeyDown={(e) =>
                e.key === 'Enter' &&
                props.lane !== 'hex' &&
                void editRegister(props.r.name, v, { lane: props.lane, index: i() })
              }
            >
              {v}
            </button>
          )}
        </For>
      </span>
    </div>
  );
}

export function RegistersView(): JSX.Element {
  const [lane, setLane] = createSignal<Lane>('v4_float');
  const [showHistory, setShowHistory] = createSignal(false);
  const regs = createStopData(
    () => (currentStop() !== null ? [currentStop(), debug.frameIndex, refresh()] : null),
    async () => debugApi.request<RegisterGroups>('opcode/registers', { level: debug.frameIndex }),
  );
  const history = createStopData(
    () => (currentStop() !== null && showHistory() ? [currentStop(), refresh()] : null),
    async () =>
      debugApi.request<{ entries: { step: number; pc: string; changed: [string, string, string][] }[]; note: string }>(
        'opcode/registerHistory',
      ),
  );
  const changed = createMemo(() => new Set(regs()?.changed ?? []));
  return (
    <div class="regs-view panel-scroll" data-registers>
      <div class="cv-toolbar">
        <span class="cv-title">
          {debug.frameIndex > 0 ? tr('Registers (frame {0})', debug.frameIndex) : tr('Registers')}
        </span>
        <span class="bl-spacer" />
        <label class="field inline small">
          <span>{tr('SIMD lanes')}</span>
          <select class="select" value={lane()} onChange={(e) => setLane(e.currentTarget.value as Lane)}>
            <For each={LANES}>{([k, l]) => <option value={k}>{l}</option>}</For>
          </select>
        </label>
        <label class="check small" title={tr('Register snapshots from recent steps. This is not reverse debugging.')}>
          <input type="checkbox" checked={showHistory()} onChange={(e) => setShowHistory(e.currentTarget.checked)} />
          {tr('Step history')}
        </label>
      </div>
      <Show when={isStopped()} fallback={<p class="dbg-empty">{tr('Registers appear when the program stops.')}</p>}>
        <Show when={showHistory()}>
          <div class="reg-history" data-history>
            <p class="muted small">{tr('Step history (not reverse debugging): what changed at each stop.')}</p>
            <For each={[...(history()?.entries ?? [])].reverse()}>
              {(h) => (
                <div class="reg-history-row">
                  <span class="mono muted">#{h.step}</span>
                  <span class="mono">{h.pc}</span>
                  <span class="mono small">
                    {h.changed
                      .filter(([n]) => !/^(rip|eip)$/.test(n))
                      .map(([n, , b]) => `${n}=${b}`)
                      .join('  ') || '—'}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <For each={regs()?.groups ?? []}>
          {(g) => (
            <section class="reg-group" data-group={g.group}>
              <h3>{tr(GROUP_TITLES[g.group] ?? g.group)}</h3>
              <For each={g.registers}>
                {(r) => (
                  <Show
                    when={r.kind === 'vector'}
                    fallback={
                      <Show
                        when={r.kind === 'flags' && r.flags}
                        fallback={
                          <div class="reg-row" classList={{ changed: changed().has(r.name) }} data-reg={r.name}>
                            <span class="reg-name">{r.name}</span>
                            <button
                              type="button"
                              class="reg-value reg-edit mono"
                              title={tr('Double-click or Enter to edit')}
                              onDblClick={() => void editRegister(r.name, r.value)}
                              onKeyDown={(e) => e.key === 'Enter' && void editRegister(r.name, r.value)}
                            >
                              {r.value}
                            </button>
                            <span class="reg-sym muted small">{r.symbol ?? r.text ?? ''}</span>
                          </div>
                        }
                      >
                        <Flags r={r} changed={changed().has(r.name)} />
                      </Show>
                    }
                  >
                    <Vector r={r} lane={lane()} changed={changed().has(r.name)} />
                  </Show>
                )}
              </For>
            </section>
          )}
        </For>
      </Show>
    </div>
  );
}
