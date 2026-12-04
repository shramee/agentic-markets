import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // Route handlers load the SDK's Node prover from node_modules as-is; only
  // the browser fetches mist.wasm as a bundled asset.
  serverExternalPackages: ['@mistcash/sdk'],
  experimental: { agentUpgrade: false },
  turbopack: { root: fileURLToPath(new URL('.', import.meta.url)) },
};

export default config;
