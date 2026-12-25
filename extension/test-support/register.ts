// Lets node's test runner load the extension's own modules: extensionless
// imports resolve as Vite does, Dexie's database is an in-memory stand-in
// (test-support/db.ts) and sync does nothing. Import this first, then the code
// under test with `await import()`.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

const stub = (name: string) => new URL(`./${name}.ts`, import.meta.url).href;
const STUBS: Record<string, string> = { './db': stub('db'), './syncEngine': stub('syncEngine') };

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL;
    const ours = parent !== undefined && !parent.includes('/node_modules/');
    let found = ours ? STUBS[specifier] : undefined;
    if (!found && ours && specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
      found = ['.ts', '/index.ts'].map((end) => new URL(specifier + end, parent)).find((u) => existsSync(u))?.href;
    }
    return found ? { url: found, shortCircuit: true } : nextResolve(specifier, context);
  },
});
