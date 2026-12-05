// The prover runs in a Web Worker so proving never blocks the page. It proves
// on the GPU where WebGPU works and falls back to the CPU in the same worker.
// The bundler emits the wasm as an asset from `new URL(..., import.meta.url)`.
import { createWorkerProver } from '@mistcash/sdk/prover';

type WorkerProver = ReturnType<typeof createWorkerProver>;

/** How long the worker may take to load its wasm and answer. */
const START_TIMEOUT_MS = 90_000;

let prover: WorkerProver | undefined;

/**
 * Every call first waits for the worker to report its backend. A worker that
 * fails to load never answers, so a failed or late start rejects the call
 * with the reason instead of leaving it pending forever.
 */
function guarded(p: WorkerProver): WorkerProver {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('The MIST prover did not start in this browser. Use a recent Chrome, Edge or Brave and reload.')),
      START_TIMEOUT_MS,
    );
  });
  const ready = Promise.race([p.backend(), timeout]).finally(() => clearTimeout(timer));
  ready.catch(() => {});
  const after =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      await ready;
      return fn(...args);
    };
  return {
    hash2: after(p.hash2),
    hash3: after(p.hash3),
    spend: after(p.spend),
    decrypt: after(p.decrypt),
    backend: () => ready,
    terminate: p.terminate,
  };
}

/** One prover per page: the wasm installs itself on the worker's globals. */
export const getProver = () =>
  (prover ??= guarded(createWorkerProver({ webgpu: true, wasmUrl: new URL('@mistcash/sdk/wasm/mist-webgpu.wasm', import.meta.url) })));
