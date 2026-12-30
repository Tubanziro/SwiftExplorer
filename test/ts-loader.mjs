import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MOCK_CORE_URL = 'mock://tauri-core';
const MOCK_EVENT_URL = 'mock://tauri-event';

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/api/core') {
      return { url: MOCK_CORE_URL, shortCircuit: true };
    }
    if (specifier === '@tauri-apps/api/event') {
      return { url: MOCK_EVENT_URL, shortCircuit: true };
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      if (!fs.existsSync(base) || fs.statSync(base).isDirectory()) {
        for (const ext of ['.ts', '.tsx', '.mjs', '.js']) {
          const candidate = `${base}${ext}`;
          if (fs.existsSync(candidate)) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (url === MOCK_CORE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function invoke(cmd, args) {
            const mock = globalThis.__TAURI_TEST_MOCK__;
            if (mock && typeof mock.invoke === 'function') {
              return mock.invoke(cmd, args);
            }
            return null;
          }
          export function convertFileSrc(path) {
            return 'asset://localhost/' + encodeURIComponent(path);
          }
        `,
      };
    }
    if (url === MOCK_EVENT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function listen(event, handler) {
            const mock = globalThis.__TAURI_TEST_MOCK__;
            if (mock && typeof mock.listen === 'function') {
              return mock.listen(event, handler);
            }
            return () => {};
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});
