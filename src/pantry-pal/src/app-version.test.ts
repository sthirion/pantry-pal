import { describe, expect, it } from 'vitest';
import rootManifest from '../../../package.json';
import { APP_VERSION, parseAppVersion } from './app-version.js';

describe('app version', () => {
  it('reads the version of the root package.json', () => {
    expect(APP_VERSION).toBe(rootManifest.version);
  });

  it('returns a MAJOR.MINOR.PATCH version', () => {
    expect(parseAppVersion({ version: '1.19.0' })).toBe('1.19.0');
  });

  it.each([
    ['no version field', { name: 'pantry-pal' }],
    ['an empty version', { version: '' }],
    ['a non-string version', { version: 1 }],
    ['a pre-release version', { version: '1.19.0-beta.1' }],
    ['a partial version', { version: '1.19' }],
    ['null', null],
    ['an array', ['1.19.0']],
  ])('rejects %s', (_case, manifest) => {
    expect(() => parseAppVersion(manifest)).toThrow(
      'The root package.json has no valid app version',
    );
  });
});
