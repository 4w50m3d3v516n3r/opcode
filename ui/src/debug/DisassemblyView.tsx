/** Disassembly (spec section 9): instructions around the current PC with the
 * source lines interleaved, symbol names, jump arrows, breakpoints on any
 * instruction, an Intel/AT&T toggle and "set next statement here". */

import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from 'solid-js';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { basename, openFile } from '../workspace/workspace.ts';
import { debugApi, type Instruction } from './api.ts';
import { breakpoints, toggleInstructionBreakpoint } from './breakpoints.ts';
import { currentFrame, currentStop, debug, isStopped, setInstructionStepping, setNextStatement } from './session.ts';
import { createStopData } from './stopData.ts';

const ROW = 20;
const sourceCache = new Map<string, string[]>();

async function sourceLines(path: string): Promise<string[]> {
  const hit = sourceCache.get(path);
  if (hit) return hit;
  try {
    const lines = (await ipc.fsRead(path)).text.split(/\r?\n/);
    sourceCache.set(path, lines);
    return lines;
  } catch {
    sourceCache.set(path, []);
    return [];
  }
}

type Row =
  | { kind: 'source'; path: string; line: number; text: string }
  | { kind: 'insn'; insn: Instruction; addr: bigint; target: bigint | null };

const JUMP = /^\s*(j[a-z]{1,4}|loop\w*)\s+(?:\*?)(0x[0-9a-f]+)/i;

const [flavorTick, setFlavorTick] = createSignal(0);

async function setFlavor(f: 'intel' | 'att'): Promise<void> {
  try {
    await debugApi.request('opcode/setDisassemblyFlavor', { flavor: f });
    await settings.set('debug.disassemblyFlavor', f);
    setFlavorTick((n) => n + 1);
  } catch (e) {
    notify({ message: tr('Could not change the syntax'), detail: String(e), severity: 'error' });
  }
}

export function DisassemblyView(): JSX.Element {
  const pc = () => currentFrame()?.instructionPointerReference;
  const data = createStopData(
    () => (currentStop() !== null && pc() ? [pc()!, currentStop(), flavorTick()] : null),
    async ([ip]) => {
      // From the function's start, so the code before the PC is visible
      // (GDB's DAP mode does not support negative instruction offsets).
      let from = ip as string;
      try {
        from = (await debugApi.request<{ address: string }>('opcode/disassemblyStart', { address: ip })).address;
      } catch {}
      const insns =
        (
          await debugApi.request<{ instructions: Instruction[] }>('disassemble', {
            memoryReference: from,
            instructionCount: 120,
            resolveSymbols: true,
          })
        ).instructions ?? [];
      const rows: Row[] = [];
      let last = '';
      for (const insn of insns) {
        const path = insn.location?.path;
        if (path && insn.line && `${path}:${insn.line}` !== last) {
          last = `${path}:${insn.line}`;
          const text = (await sourceLines(path))[insn.line - 1] ?? '';
          rows.push({ kind: 'source', path, line: insn.line, text });
        }
        const m = JUMP.exec(insn.instruction);
        rows.push({ kind: 'insn', insn, addr: BigInt(insn.address), target: m?.[2] ? BigInt(m[2]) : null });
      }
      return rows;
    },
  );
  const current = () => (pc() ? BigInt(pc()!) : null);
  let body!: HTMLDivElement;
  createEffect(
    on(data, () =>
      requestAnimationFrame(() => body?.querySelector('.dis-insn.current')?.scrollIntoView({ block: 'center' })),
    ),
  );
  const bpSet = createMemo(() => new Set(breakpoints.instructions.map((b) => BigInt(b.address))));
  // Jump arrows between visible rows, each in its own lane.
  const arrows = createMemo(() => {
    const rows = data() ?? [];
    const index = new Map<bigint, number>();
    rows.forEach((r, i) => {
      if (r.kind === 'insn') index.set(r.addr, i);
    });
    const list: { from: number; to: number; lane: number }[] = [];
    rows.forEach((r, i) => {
      if (r.kind !== 'insn' || r.target === null) return;
      const to = index.get(r.target);
      if (to === undefined) return;
      const lo = Math.min(i, to);
      const hi = Math.max(i, to);
      let lane = 0;
      while (list.some((a) => a.lane === lane && Math.min(a.from, a.to) <= hi && Math.max(a.from, a.to) >= lo)) lane++;
      list.push({ from: i, to, lane: Math.min(lane, 5) });
    });
    return list;
  });
  const flavor = () => settings.get<'intel' | 'att'>('debug.disassemblyFlavor') ?? 'intel';
  return (
    <div class="dis-view" data-disassembly>
      <div class="cv-toolbar">
        <span class="cv-title">
          {tr('Disassembly')}
          <Show when={currentFrame()}>
            {(f) => (
              <>
                : <strong>{f().name}</strong>
              </>
            )}
          </Show>
        </span>
        <div class="cv-seg" role="group" aria-label={tr('Syntax')}>
          <button type="button" classList={{ active: flavor() === 'intel' }} onClick={() => void setFlavor('intel')}>
            Intel
          </button>
          <button type="button" classList={{ active: flavor() === 'att' }} onClick={() => void setFlavor('att')}>
            AT&T
          </button>
        </div>
        <label class="check small" title={tr('F10/F11 step one instruction instead of one line')}>
          <input
            type="checkbox"
            checked={debug.instructionStepping}
            onChange={(e) => setInstructionStepping(e.currentTarget.checked)}
            data-action="instruction-stepping"
          />
          {tr('Step by instruction')}
        </label>
      </div>
      <div class="dis-body panel-scroll" ref={body}>
        <Show
          when={isStopped()}
          fallback={<p class="dbg-empty">{tr('The disassembly appears when the program stops.')}</p>}
        >
          <div class="dis-grid" style={{ position: 'relative' }}>
            <svg class="dis-arrows" width="56" height={(data()?.length ?? 0) * ROW} aria-hidden="true">
              <For each={arrows()}>
                {(a) => {
                  const x = 50 - a.lane * 8;
                  const y1 = a.from * ROW + ROW / 2;
                  const y2 = a.to * ROW + ROW / 2;
                  const back = a.to < a.from;
                  return (
                    <path
                      class={`dis-arrow ${back ? 'back' : ''}`}
                      d={`M54 ${y1} H${x} V${y2} H54 M50 ${y2 - 3} L54 ${y2} L50 ${y2 + 3}`}
                    />
                  );
                }}
              </For>
            </svg>
            <For each={data() ?? []}>
              {(r) =>
                r.kind === 'source' ? (
                  <button
                    type="button"
                    class="dis-row dis-source"
                    style={{ height: `${ROW}px` }}
                    onClick={() => void openFile(r.path, { line: r.line })}
                    title={`${r.path}:${r.line}`}
                  >
                    <span class="dis-src-loc">
                      {basename(r.path)}:{r.line}
                    </span>
                    <span class="dis-src-text">{r.text.trim()}</span>
                  </button>
                ) : (
                  <div
                    class="dis-row dis-insn"
                    classList={{ current: r.addr === current() }}
                    style={{ height: `${ROW}px` }}
                    data-address={r.insn.address}
                  >
                    <button
                      type="button"
                      class="dis-bp"
                      classList={{ on: bpSet().has(r.addr) }}
                      aria-label={tr('Breakpoint at {0}', r.insn.address)}
                      onClick={() => toggleInstructionBreakpoint(r.insn.address)}
                    />
                    <span class="dis-pc">{r.addr === current() ? '▶' : ''}</span>
                    <span class="dis-addr mono">{r.insn.address}</span>
                    <span class="dis-sym mono muted">{r.insn.symbol ?? ''}</span>
                    <span class="dis-bytes mono muted">{r.insn.instructionBytes ?? ''}</span>
                    <span class="dis-text mono">{r.insn.instruction}</span>
                    <button
                      type="button"
                      class="icon-btn dis-setpc"
                      title={tr('Set next statement here')}
                      aria-label={tr('Set next statement here')}
                      onClick={() => void setNextStatement({ address: r.insn.address })}
                    >
                      <Icon name="play" size={10} />
                    </button>
                  </div>
                )
              }
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}
