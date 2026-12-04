// The prover runs in a Web Worker so proving never blocks the page. It proves
// on the GPU where WebGPU works and falls back to the CPU in the same worker.
// The bundler emits the wasm as an asset from `new URL(..., import.meta.url)`.
import { createWorkerProver } from '@mistcash/sdk/prover';

let prover: ReturnType<typeof createWorkerProver> | undefined;

/** One prover per page: the wasm installs itself on the worker's globals. */
export const getProver = () =>
  (prover ??= createWorkerProver({ webgpu: true, wasmUrl: new URL('@mistcash/sdk/wasm/mist-webgpu.wasm', import.meta.url) }));
