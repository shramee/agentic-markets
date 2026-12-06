// Lets Node run the app's TypeScript outside Next: `@/` maps to this folder,
// as in tsconfig.json, and an import without an extension finds its `.ts` or
// `.tsx` file. Loaded with `node --import ./scripts/paths.mjs`.
import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const isFile = (url) => existsSync(url) && statSync(url).isFile();

registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith('@/') || specifier.startsWith('./') || specifier.startsWith('../');
    if (!local || !context.parentURL?.startsWith('file:')) return next(specifier, context);
    const base = specifier.startsWith('@/') ? new URL(specifier.slice(2), root) : new URL(specifier, context.parentURL);
    for (const suffix of ['', '.ts', '.tsx', '/index.ts']) {
      const url = new URL(base.href + suffix);
      if (isFile(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});
