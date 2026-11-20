/// <reference lib="webworker" />
// Bootstrap for one plugin worker. Same-origin module, so WebView2 allows it;
// the plugin itself is imported from a blob inside the runtime (ADR-003).
import { startWorkerRuntime, type WorkerScope } from '@opcode/api/runtime';

startWorkerRuntime(self as unknown as WorkerScope);
