/** Memory (spec section 9): hex + ASCII, formats, go to expression, follow
 * pointer, edit bytes, region info, live updates on every stop. */

import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from 'solid-js';
import { notify } from '../core/notifications.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { debugApi } from './api.ts';
import { debug, evaluate, isStopped, stopTick } from './session.ts';

type Format = 'hex8' | 'hex16' | 'hex32' | 'hex64' | 'i32' | 'u32' | 'f32' | 'f64';
const FORMATS: [Format, string, number][] = [
  ['hex8', mark('Hex bytes'), 1],
  ['hex16', mark('Hex 16-bit'), 2],
  ['hex32', mark('Hex 32-bit'), 4],
  ['hex64', mark('Hex 64-bit'), 8],
  ['i32', mark('Signed 32-bit'), 4],
  ['u32', mark('Unsigned 32-bit'), 4],
  ['f32', mark('Float'), 4],
  ['f64', mark('Double'), 8],
];
const PAGE = 256;
const PER_ROW = 16;

const [target, setTarget] = createSignal<{ expression: string; address: bigint } | null>(null);

/** Open the memory view at an expression or address (`$rsp`, `&values[0]`, `0x5ffd60`). */
export async function showMemory(expression: string): Promise<void> {
  const { layoutActions } = await import('../workbench/layoutStore.ts');
  layoutActions.reveal('memory');
  await goTo(expression);
}

async function goTo(expression: string): Promise<void> {
  const e = expression.trim();
  if (!e) return;
  try {
    let address: bigint;
    if (/^(0x[0-9a-f]+|\d+)$/i.test(e)) address = BigInt(e);
    else {
      const r = await evaluate(e, 'watch');
      const ref = r.memoryReference ?? /0x[0-9a-f]+/i.exec(r.result)?.[0];
      if (!ref) throw new Error(tr('{0} = {1} is not an address', e, r.result));
      address = BigInt(ref);
    }
    setTarget({ expression: e, address });
  } catch (err) {
    notify({ message: tr('Cannot show that memory'), detail: String(err), severity: 'error' });
  }
}

function decode(bytes: Uint8Array, fmt: Format, size: number): string[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let i = 0; i + size <= bytes.length; i += size) {
    switch (fmt) {
      case 'hex8':
        out.push(bytes[i]!.toString(16).padStart(2, '0'));
        break;
      case 'hex16':
        out.push(dv.getUint16(i, true).toString(16).padStart(4, '0'));
        break;
      case 'hex32':
        out.push(dv.getUint32(i, true).toString(16).padStart(8, '0'));
        break;
      case 'hex64':
        out.push(dv.getBigUint64(i, true).toString(16).padStart(16, '0'));
        break;
      case 'i32':
        out.push(String(dv.getInt32(i, true)));
        break;
      case 'u32':
        out.push(String(dv.getUint32(i, true)));
        break;
      case 'f32':
        out.push(dv.getFloat32(i, true).toPrecision(7));
        break;
      case 'f64':
        out.push(dv.getFloat64(i, true).toPrecision(15));
        break;
    }
  }
  return out;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function MemoryView(): JSX.Element {
  const [fmt, setFmt] = createSignal<Format>('hex8');
  const [bytes, setBytes] = createSignal<Uint8Array | null>(null);
  const [previous, setPrevious] = createSignal<Uint8Array | null>(null);
  const [region, setRegion] = createSignal<string>('');
  const [input, setInput] = createSignal('$rsp');
  const [unreadable, setUnreadable] = createSignal<string | null>(null);
  const size = () => FORMATS.find((f) => f[0] === fmt())![2];

  const load = async () => {
    const t = target();
    if (!t || !isStopped()) return;
    try {
      const r = await debugApi.request<{ address: string; data?: string; unreadableBytes?: number }>('readMemory', {
        memoryReference: `0x${t.address.toString(16)}`,
        count: PAGE,
      });
      const raw = atob(r.data ?? '');
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      setPrevious(bytes());
      setBytes(arr);
      setUnreadable(arr.length < PAGE ? tr('{0} bytes could not be read', PAGE - arr.length) : null);
      const reg = await debugApi.request<{ kind: string; section?: string; module?: string; symbol?: string }>(
        'opcode/region',
        { address: `0x${t.address.toString(16)}` },
      );
      setRegion(
        [
          reg.kind === 'stack'
            ? tr('thread stack')
            : reg.kind === 'module'
              ? tr('{0} of {1}', reg.section, reg.module?.split(/[\\/]/).pop())
              : tr('heap or other memory'),
          reg.symbol ? tr('near {0}', reg.symbol) : '',
        ]
          .filter(Boolean)
          .join(', '),
      );
    } catch (e) {
      setBytes(null);
      setUnreadable(String(e));
    }
  };
  createEffect(on([target, stopTick], () => void load()));

  const rows = createMemo(() => {
    const b = bytes();
    const t = target();
    if (!b || !t) return [];
    const out: { addr: bigint; cells: string[]; ascii: string; changed: boolean[]; offset: number }[] = [];
    const prev = previous();
    for (let off = 0; off < b.length; off += PER_ROW) {
      const chunk = b.subarray(off, off + PER_ROW);
      const changed: boolean[] = [];
      for (let k = 0; k < chunk.length; k += size()) {
        let c = false;
        for (let j = 0; j < size(); j++) if (prev && prev[off + k + j] !== chunk[k + j]) c = true;
        changed.push(c);
      }
      out.push({
        addr: t.address + BigInt(off),
        cells: decode(chunk, fmt(), size()),
        ascii: Array.from(chunk, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '·')).join(''),
        changed,
        offset: off,
      });
    }
    return out;
  });

  const edit = async (offset: number, current: string) => {
    const { showInputBox } = await import('../workbench/palette.ts');
    const v = await showInputBox({
      prompt: tr('New bytes at offset {0} (hex, e.g. "90 90" or "deadbeef")', offset),
      value: fmt() === 'hex8' ? current : '',
    });
    if (!v) return;
    const hex = v.replace(/[\s,]/g, '');
    if (!/^([0-9a-f]{2})+$/i.test(hex))
      return notify({ message: tr('Enter hex bytes, e.g. 90 90'), severity: 'error' });
    const data = new Uint8Array(hex.length / 2);
    for (let i = 0; i < data.length; i++) data[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    try {
      await debugApi.request('writeMemory', {
        memoryReference: `0x${target()!.address.toString(16)}`,
        offset,
        data: b64(data),
      });
      await load();
    } catch (e) {
      notify({ message: tr('Writing memory failed'), detail: String(e), severity: 'error' });
    }
  };

  const follow = (value: string) => {
    if (fmt() !== 'hex64' && fmt() !== 'hex32') return;
    void goTo(`0x${value}`);
  };

  return (
    <div class="mem-view" data-memory>
      <div class="cv-toolbar">
        <form
          class="row-gap"
          onSubmit={(e) => {
            e.preventDefault();
            void goTo(input());
          }}
        >
          <input
            class="input small mono"
            value={input()}
            onInput={(e) => setInput(e.currentTarget.value)}
            placeholder={tr('Address or expression')}
            aria-label={tr('Address or expression')}
            data-field="memory-address"
          />
          <button type="submit" class="btn-ghost" disabled={!isStopped()}>
            {tr('Go')}
          </button>
        </form>
        <select
          class="select"
          value={fmt()}
          onChange={(e) => setFmt(e.currentTarget.value as Format)}
          aria-label={tr('Format')}
        >
          <For each={FORMATS}>{([k, l]) => <option value={k}>{tr(l)}</option>}</For>
        </select>
        <button
          type="button"
          class="btn-ghost"
          disabled={!target()}
          onClick={() => target() && setTarget({ ...target()!, address: target()!.address - BigInt(PAGE) })}
        >
          ↑
        </button>
        <button
          type="button"
          class="btn-ghost"
          disabled={!target()}
          onClick={() => target() && setTarget({ ...target()!, address: target()!.address + BigInt(PAGE) })}
        >
          ↓
        </button>
        <span class="muted small" data-region>
          {region()}
        </span>
      </div>
      <div class="mem-body panel-scroll">
        <Show
          when={isStopped()}
          fallback={<p class="dbg-empty">{tr('Memory can be read while the program is stopped.')}</p>}
        >
          <Show
            when={target()}
            fallback={<p class="dbg-empty">{tr('Enter an address or expression (e.g. $rsp, &values[0]).')}</p>}
          >
            <Show when={unreadable()}>
              <p class="cv-note">{unreadable()}</p>
            </Show>
            <table class="mem-table mono">
              <tbody>
                <For each={rows()}>
                  {(r) => (
                    <tr>
                      <td class="mem-addr">{`0x${r.addr.toString(16).padStart(debug.arch === 'x86' ? 8 : 16, '0')}`}</td>
                      <td class="mem-cells">
                        <For each={r.cells}>
                          {(c, i) => (
                            <button
                              type="button"
                              class="mem-cell"
                              classList={{ changed: r.changed[i()] }}
                              title={tr('Double-click or Enter to edit; Ctrl+click a pointer (hex 32/64) to follow it')}
                              onDblClick={() => void edit(r.offset + i() * size(), c)}
                              onKeyDown={(e) => e.key === 'Enter' && void edit(r.offset + i() * size(), c)}
                              onClick={(e) => e.ctrlKey && follow(c)}
                              data-offset={r.offset + i() * size()}
                            >
                              {c}
                            </button>
                          )}
                        </For>
                      </td>
                      <td class="mem-ascii">{r.ascii}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <p class="muted small mem-hint">
              {tr('Double-click a value to edit it. Ctrl+click a 32/64-bit hex value to follow the pointer.')}
            </p>
          </Show>
        </Show>
      </div>
    </div>
  );
}
