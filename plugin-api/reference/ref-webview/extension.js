// @ts-check
/** Reference plugin: a webview panel fed by the build API. */

/** @typedef {import('../../types/index').OpcodeApi} OpcodeApi */
/** @typedef {import('../../types/index').PluginContext} PluginContext */

/** @param {OpcodeApi} api */
async function collect(api) {
  const info = await api.build.getInfo();
  const rows = [];
  for (const t of info.targets) {
    if (!t.output || !/\.(exe|dll)$/i.test(t.output)) continue;
    try {
      const pe = await api.build.getPeInfo(t.output);
      rows.push({
        target: t.name,
        file: t.output,
        imports: pe.imports.map((i) => ({ dll: i.dll, count: i.functions.length })),
      });
    } catch (e) {
      rows.push({ target: t.name, file: t.output, error: String(e) });
    }
  }
  return { configured: info.configured, rows };
}

/** @param {OpcodeApi} api @param {PluginContext} ctx */
export function activate(api, ctx) {
  const send = async () => api.ui.postMessage('outputs', { type: 'data', ...(await collect(api)) });
  ctx.subscriptions.push(
    // The page says "ready" when it has loaded; then it gets the data.
    api.ui.onDidReceiveMessage('outputs', (m) => {
      if (m && typeof m === 'object' && /** @type {{type?: string}} */ (m).type === 'ready') void send();
    }),
    api.build.onDidFinish(() => void send()),
    api.commands.registerCommand('ref-webview.show', async () => {
      api.ui.revealPanel('outputs');
      await send();
    }),
  );
}

export const tests = {
  /** @param {OpcodeApi} api */
  async 'collects build outputs'(api) {
    const r = await collect(api);
    if (!Array.isArray(r.rows)) throw new Error('rows missing');
  },
};
