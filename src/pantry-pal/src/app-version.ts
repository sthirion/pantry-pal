import { readFileSync } from 'node:fs';

const SEMVER = /^\d+\.\d+\.\d+$/;

/** The `version` of a parsed package.json, or an error when it is missing or not `MAJOR.MINOR.PATCH`. */
export function parseAppVersion(manifest: unknown): string {
  const version =
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error('The root package.json has no valid app version');
  }
  return version;
}

/**
 * The app version from the root package.json, read once at startup. `src/` (dev, tests) and `dist/`
 * (production) sit at the same depth, and the deploy ships the root package.json. A missing or invalid
 * version stops the server at startup, so a broken release fails the deploy health check and is rolled back.
 */
export const APP_VERSION = parseAppVersion(
  JSON.parse(
    readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
  ),
);
