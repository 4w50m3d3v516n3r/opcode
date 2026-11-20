// Minimal W3C WebDriver client over fetch. Only what the E2E suite needs, with no
// dependencies (WebdriverIO pins newer Node releases than we require).
const ELEMENT = 'element-6066-11e4-a23f-4a2c5ff0d4a5';
// W3C key, with the legacy JSON-wire key as fallback.
const elementId = (ref) => ref[ELEMENT] ?? ref.ELEMENT ?? Object.values(ref)[0];
export const Keys = { Enter: '\uE007', Escape: '\uE00C', ArrowDown: '\uE015' };

export class WebDriver {
  constructor(base, sessionId) {
    this.base = base;
    this.sessionId = sessionId;
  }

  static async connect(base, capabilities) {
    const res = await call(base, 'POST', '/session', { capabilities: { alwaysMatch: capabilities } });
    return new WebDriver(base, res.sessionId);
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
    signal: AbortSignal.timeout(path === '/session' ? 30000 : 15000),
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
