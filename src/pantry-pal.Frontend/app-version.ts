import { readFileSync } from 'node:fs';

// The app version lives in one place: the root package.json. Vite and Vitest inline it as __APP_VERSION__.
const rootManifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

export const appVersionDefine = {
  __APP_VERSION__: JSON.stringify(rootManifest.version),
};
