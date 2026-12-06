import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The `@/` imports tsconfig.json maps to this folder.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
