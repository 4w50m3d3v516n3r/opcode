// @ts-check
/// <reference path="../../plugin-api/src/index.ts" />

/**
 * @param {import('@opcode/api').OpcodeApi} api
 * @param {import('@opcode/api').PluginContext} ctx
 */
export async function activate(api, ctx) {
  api.log.info(`activated (plugin ${ctx.id} v${ctx.version})`);

  ctx.subscriptions.push(
    api.commands.registerCommand('hello.sayHello', async () => {
      const greeting = await api.settings.get('hello.greeting');
      api.ui.showNotification({ message: String(greeting), severity: 'info' });
      return greeting;
    }),

    api.commands.registerCommand('hello.countCommands', async () => {
      const commands = await api.commands.getCommands();
      api.ui.showNotification({
        message: `${commands.length} commands are registered on the Command Bus.`,
        severity: 'info',
      });
      return commands.length;
    }),
  );
}

export function deactivate() {}
