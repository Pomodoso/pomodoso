// Lets node's test runner load the app's own modules: `@/` and extensionless
// imports resolve as Metro does, and native modules are replaced by stubs
// (SQLite by node's). Import this first, then the code under test with
// `await import()`.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const stub = (name: string) => new URL(`./${name}.ts`, import.meta.url).href;
const STUBS: Record<string, string> = {
  '@/db/client': stub('db'),
  '@/notifications': stub('native'),
  '@/utils/sync': stub('native'),
  '@/lib/supabase': stub('native'),
  '@pomodoso/api': stub('native'),
  '@/utils/sounds': stub('native'),
  '@/utils/syncedSettings': stub('native'),
  'expo-crypto': stub('native'),
  'expo-sqlite': stub('native'),
  'expo-file-system': stub('native'),
  'expo-sharing': stub('native'),
  'react-native': stub('native'),
  react: stub('native'),
  './useSettings': stub('native'),
};

const source = (url: URL) => ['.ts', '.tsx', '/index.ts'].map((end) => new URL(url.href + end)).find((u) => existsSync(u))?.href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const found = STUBS[specifier]
      ?? (specifier.startsWith('@/') ? source(new URL(specifier.slice(2), root))
        : specifier.startsWith('.') && context.parentURL && !context.parentURL.includes('/node_modules/') && !/\.[a-z]+$/.test(specifier) ? source(new URL(specifier, context.parentURL))
        : undefined);
    return found ? { url: found, shortCircuit: true } : nextResolve(specifier, context);
  },
});
