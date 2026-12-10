// Minimal W3C WebDriver client over fetch. Only what the E2E suite needs, with no
// dependencies (WebdriverIO pins newer Node releases than we require).
const ELEMENT = 'element-6066-11e4-a23f-4a2c5ff0d4a5';
const SCRIPT_TIMEOUT = 120_000;
// W3C key, with the legacy JSON-wire key as fallback.
const elementId = (ref) => ref[ELEMENT] ?? ref.ELEMENT ?? Object.values(ref)[0];
export const Keys = { Enter: '\uE007', Escape: '\uE00C', ArrowDown: '\uE015', Alt: '\uE00A', Delete: '\uE017' };

export class WebDriver {
  constructor(base, sessionId) {
    this.base = base;
    this.sessionId = sessionId;
  }

  static async connect(base, capabilities) {
    const res = await call(base, 'POST', '/session', { capabilities: { alwaysMatch: capabilities } });
    const driver = new WebDriver(base, res.sessionId);
    // In-page calls may wait on long IPC (a first configure and build, a
    // toolchain validation): 2 minutes instead of WebDriver's 30 s.
    await driver.cmd('POST', '/timeouts', { script: SCRIPT_TIMEOUT });
    return driver;
  }

  cmd(method, path, body) {
    return call(this.base, method, `/session/${this.sessionId}${path}`, body);
  }

  async $(css) {
    const el = await this.cmd('POST', '/element', { using: 'css selector', value: css });
    return new Element(this, elementId(el));
  }

  async $$(css) {
    const els = await this.cmd('POST', '/elements', { using: 'css selector', value: css });
    return els.map((e) => new Element(this, elementId(e)));
  }

  /** Run `fn` in the page; its source is sent, so it must be self-contained. */
  execute(fn, ...args) {
    return this.cmd('POST', '/execute/sync', { script: `return (${fn}).apply(null, arguments)`, args });
  }

  /** Run an async `fn` in the page and wait for its promise. */
  executeAsync(fn, ...args) {
    const script = `const done = arguments[arguments.length - 1];
      Promise.resolve((${fn}).apply(null, Array.prototype.slice.call(arguments, 0, -1)))
        .then(done, (e) => done({ __error: String(e && e.stack || e) }));`;
    return this.cmd('POST', '/execute/async', { script, args }).then((r) => {
      if (r?.__error) throw new Error(r.__error);
      return r;
    });
  }

  /** Type real (trusted) key events into the focused element, one keyDown/keyUp per character. */
  async typeKeys(text, pauseMs = 0) {
    const actions = [];
    for (const ch of text) {
      actions.push({ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch });
      if (pauseMs) actions.push({ type: 'pause', duration: pauseMs });
    }
    await this.cmd('POST', '/actions', { actions: [{ type: 'key', id: 'kbd', actions }] });
    await this.cmd('DELETE', '/actions');
  }

  /**
   * Start a command without waiting for it. Needed for commands that wait for
   * user input (quick picks): WebDriver runs one command per session at a
   * time, so awaiting them would block the keystrokes that complete them.
   */
  fire(id, args) {
    return this.execute(
      (cid, cargs) => {
        window.__TAURI_INTERNALS__.invoke('commands_execute', { id: cid, args: cargs ?? null }).catch(() => {});
      },
      id,
      args ?? null,
    );
  }

  /** Run a Command Bus command through the core, exactly like the palette does. */
  run(id, args) {
    return this.executeAsync(
      (cid, cargs) => window.__TAURI_INTERNALS__.invoke('commands_execute', { id: cid, args: cargs ?? null }),
      id,
      args ?? null,
    );
  }

  /** Wait until an element matching `css` exists and is visible, then return it. */
  async waitFor(css, { timeout = 5000 } = {}) {
    await waitUntil(
      async () => {
        try {
          return await this.execute((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
          }, css);
        } catch {
          return false;
        }
      },
      { timeout, message: `element '${css}' did not appear` },
    );
    return this.$(css);
  }

  /** Switch into an iframe (an Element), or back to the page with `null`. */
  /** Switch into the iframe matching `css`, or back to the page with `null`. */
  async switchToFrame(css) {
    if (css === null) return this.cmd('POST', '/frame', { id: null });
    // By index: works across origins (sandboxed frames) on every driver.
    const index = await this.execute((sel) => {
      const el = document.querySelector(sel);
      if (!el) return -1;
      for (let i = 0; i < window.frames.length; i++) if (window.frames[i] === el.contentWindow) return i;
      return -1;
    }, css);
    if (index < 0) throw new Error(`no frame '${css}'`);
    return this.cmd('POST', '/frame', { id: index });
  }

  close() {
    return this.cmd('DELETE', '').catch(() => {});
  }
}

class Element {
  constructor(driver, id) {
    this.driver = driver;
    this.id = id;
  }
  click() {
    return this.driver.cmd('POST', `/element/${this.id}/click`, {});
  }
  type(text) {
    return this.driver.cmd('POST', `/element/${this.id}/value`, { text });
  }
  text() {
    return this.driver.cmd('GET', `/element/${this.id}/text`);
  }
}

async function call(base, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Never let one stuck request hang the whole suite.
    // Sessions, async scripts and long typing actions legitimately take longer.
    signal: AbortSignal.timeout(
      /\/execute\/async$/.test(path)
        ? SCRIPT_TIMEOUT + 10_000
        : path === '/session' || /\/actions$/.test(path)
          ? 60000
          : 15000,
    ),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${json.value?.error ?? res.status} ${json.value?.message ?? ''}`);
  return json.value;
}

export async function waitUntil(cond, { timeout = 5000, interval = 100, message = 'condition not met' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`timed out after ${timeout} ms: ${message}`);
}
