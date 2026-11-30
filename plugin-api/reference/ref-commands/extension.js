// @ts-check
/** Reference plugin: commands, a status bar item, settings, storage, a quick pick. */

/** @typedef {import('../../types/index').OpcodeApi} OpcodeApi */
/** @typedef {import('../../types/index').PluginContext} PluginContext */

/** @param {OpcodeApi} api @param {PluginContext} ctx */
export async function activate(api, ctx) {
  // Storage survives restarts.
  let count = (await api.storage.get('count')) ?? 0;
  const item = api.ui.createStatusBarItem({
    id: 'counter',
    text: `Count: ${count}`,
    tooltip: 'Click to count',
    command: 'ref-commands.count',
  });
  ctx.subscriptions.push(item);

  ctx.subscriptions.push(
    api.commands.registerCommand('ref-commands.count', async () => {
      const step = (await api.settings.get('refCommands.step')) ?? 1;
      count += Number(step);
      await api.storage.set('count', count);
      item.update({ text: `Count: ${count}` });
      return count;
    }),
    api.commands.registerCommand('ref-commands.pick', async () => {
      const reg = await api.ui.showQuickPick(
        [
          { id: 'rcx', label: 'rcx', description: '1st integer argument (Win64)' },
          { id: 'rdx', label: 'rdx', description: '2nd integer argument' },
          { id: 'r8', label: 'r8', description: '3rd integer argument' },
          { id: 'r9', label: 'r9', description: '4th integer argument' },
        ],
        { placeholder: 'Pick a register' },
      );
      if (reg) api.ui.showNotification({ message: `You picked ${reg}` });
      return reg ?? null;
    }),
    api.settings.onDidChange((keys) => {
      if (keys.includes('refCommands.step')) api.log.info('step changed');
    }),
  );
}

export const tests = {
  /** @param {OpcodeApi} api */
  async 'count adds the step and persists it'(api) {
    const before = (await api.storage.get('count')) ?? 0;
    const after = await api.commands.executeCommand('ref-commands.count');
    if (after !== before + 1) throw new Error(`expected ${before + 1}, got ${after}`);
    if ((await api.storage.get('count')) !== after) throw new Error('not stored');
  },
};
