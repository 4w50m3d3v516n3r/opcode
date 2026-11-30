// @ts-check
/** PE Imports: a panel with the DLL imports of the current build output. */

/** @typedef {import('./types/index').OpcodeApi} OpcodeApi */

/** The newest executable: the last quick build, else the project's first .exe/.dll target. */
let lastProgram = null;

/** @param {OpcodeApi} api */
async function currentOutput(api) {
  if (lastProgram) return lastProgram;
  const info = await api.build.getInfo();
  const t = info.targets.find((x) => x.output && /\.(exe|dll)$/i.test(x.output));
  return t?.output ?? null;
}

/** @param {OpcodeApi} api */
export async function listImports(api) {
  const file = await currentOutput(api);
  if (!file) return { file: null, imports: [] };
  const pe = await api.build.getPeInfo(file);
  return { file, imports: pe.imports.map((i) => ({ dll: i.dll, functions: i.functions })) };
}

/** @param {OpcodeApi} api @param {import('./types/index').PluginContext} ctx */
export function activate(api, ctx) {
  const refresh = async () => {
    try {
      api.ui.postMessage('imports', { type: 'imports', ...(await listImports(api)) });
    } catch (e) {
      api.ui.postMessage('imports', { type: 'error', message: String(e) });
    }
  };
  ctx.subscriptions.push(
    api.ui.onDidReceiveMessage('imports', (m) => {
      if (/** @type {{type?: string}} */ (m)?.type === 'ready') void refresh();
    }),
    api.build.onDidFinish((r) => {
      if (r.ok && r.program) lastProgram = r.program;
      void refresh();
    }),
    api.commands.registerCommand('{{id}}.refresh', async () => {
      api.ui.revealPanel('imports');
      await refresh();
      return listImports(api);
    }),
  );
}

export const tests = {
  /** @param {OpcodeApi} api */
  async 'lists imports without failing when nothing is built'(api) {
    const r = await listImports(api);
    if (!Array.isArray(r.imports)) throw new Error('imports is not a list');
  },
};
