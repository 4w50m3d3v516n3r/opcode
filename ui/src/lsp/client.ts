/**
 * Minimal LSP client: lifecycle, request/response, document sync and the
 * server→client requests real servers send. Transport is the core's process
 * host (ipc.lspSend / lsp://message). Feature mapping to Monaco lives in
 * providers.ts.
 */
import { ipc } from '../core/ipc.ts';
import { append } from '../core/log.ts';

export interface LspPosition {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

type Pending = { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> };

export interface ClientHooks {
  onNotification(method: string, params: unknown): void;
  /** Server → client requests; return the result (or throw). */
  onRequest(method: string, params: unknown): Promise<unknown> | unknown;
}

const REQUEST_TIMEOUT_MS = 20_000;

export class LspClient {
  capabilities: Record<string, unknown> = {};
  /** LSP capability names this client must not be used for (contribution's disabledFeatures). */
  disabled = new Set<string>();
  private nextId = 1;
  private pending = new Map<number, Pending>();
  readonly channel: string;

  constructor(
    readonly key: string,
    readonly name: string,
    private hooks: ClientHooks,
  ) {
    this.channel = `LSP: ${name}`;
  }

  async initialize(rootUri: string | null, initializationOptions: unknown): Promise<void> {
    const result = (await this.request('initialize', {
      processId: null,
      clientInfo: { name: 'Opcode', version: '0.2' },
      rootUri,
      workspaceFolders: rootUri ? [{ uri: rootUri, name: rootUri.split('/').pop() }] : null,
      initializationOptions: initializationOptions ?? undefined,
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        window: { workDoneProgress: true, showMessage: {} },
        workspace: {
          configuration: true,
          workspaceFolders: true,
          applyEdit: true,
          workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] },
        },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          completion: {
            completionItem: {
              snippetSupport: true,
              documentationFormat: ['markdown', 'plaintext'],
              insertReplaceSupport: false,
              labelDetailsSupport: true,
            },
            contextSupport: true,
          },
          signatureHelp: {
            signatureInformation: {
              documentationFormat: ['markdown', 'plaintext'],
              parameterInformation: { labelOffsetSupport: true },
            },
          },
          definition: { linkSupport: true },
          declaration: { linkSupport: true },
          references: {},
          rename: { prepareSupport: false },
          // Refactorings and fixes (refactoring spec §2.1): shown as a preview first.
          codeAction: {
            codeActionLiteralSupport: {
              codeActionKind: {
                valueSet: [
                  '',
                  'quickfix',
                  'refactor',
                  'refactor.extract',
                  'refactor.inline',
                  'refactor.rewrite',
                  'source',
                ],
              },
            },
            isPreferredSupport: true,
          },
          formatting: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: { relatedInformation: false, codeDescriptionSupport: true },
        },
      },
    })) as { capabilities?: Record<string, unknown> };
    this.capabilities = result?.capabilities ?? {};
    this.notify('initialized', {});
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name}: '${method}' timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ipc.lspSend(this.key, { jsonrpc: '2.0', id, method, params }).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(String(e)));
      });
    });
  }

  notify(method: string, params: unknown): void {
    void ipc.lspSend(this.key, { jsonrpc: '2.0', method, params }).catch(() => {});
  }

  /** Cancel-friendly wrapper: drop the result if Monaco cancelled the request. */
  async requestCancellable<T>(
    method: string,
    params: unknown,
    token: { isCancellationRequested: boolean },
  ): Promise<T | null> {
    const r = await this.request<T>(method, params);
    return token.isCancellationRequested ? null : r;
  }

  handle(msg: {
    id?: number | string;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { message: string };
  }): void {
    if (msg.method && msg.id !== undefined) {
      Promise.resolve()
        .then(() => this.hooks.onRequest(msg.method as string, msg.params))
        .then((result) => ipc.lspSend(this.key, { jsonrpc: '2.0', id: msg.id, result: result ?? null }))
        .catch((e) =>
          ipc.lspSend(this.key, { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e) } }),
        );
      return;
    }
    if (msg.method) {
      this.hooks.onNotification(msg.method, msg.params);
      return;
    }
    const p = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id as number);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }

  failAll(reason: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  log(line: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    append(this.channel, level, line);
  }
}
