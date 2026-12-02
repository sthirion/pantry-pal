import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIMATE_SEASONS, SHOPPING_SEASONS } from './appearance.types';
import { BACKGROUND_ASSET_URLS } from './backgroundAssets';

const PUBLIC_DIR = join(import.meta.dirname, '..', '..', 'public');
const urls = Object.values(BACKGROUND_ASSET_URLS);

const swPrecachedBackgrounds = () => {
  const source = readFileSync(join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const list = /const BACKGROUND_URLS = \[([^\]]*)\]/.exec(source)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
};

describe('background assets', () => {
  it('has an image for each of the four climate and ten shopping seasons', () => {
    expect(Object.keys(BACKGROUND_ASSET_URLS).sort()).toEqual(
      [...CLIMATE_SEASONS, ...SHOPPING_SEASONS].sort(),
    );
    expect(urls).toHaveLength(14);
  });

  it('points each season at its own file', () => {
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('uses the uploaded JPEGs for Christmas and winter', () => {
    const uploaded = [
      ['christmas', '/backgrounds/christmas.jpg'],
      ['winter', '/backgrounds/winter.jpg'],
    ] as const;

    for (const [season, url] of uploaded) {
      expect(BACKGROUND_ASSET_URLS[season]).toBe(url);
      expect(readFileSync(join(PUBLIC_DIR, url)).subarray(0, 3)).toEqual(
        Buffer.from([0xff, 0xd8, 0xff]),
      );
    }
  });

  it('ships 14 files with distinct pictures', () => {
    const files = urls.map((url) =>
      readFileSync(join(PUBLIC_DIR, url)).toString('base64'),
    );

    expect(new Set(files).size).toBe(urls.length);
  });

  it('ships only decorative images, with no script or linked resource', () => {
    const unsafe =
      /<script|<foreignObject|\son[a-z]+=|xlink:href|<image|href="(?!#)/i;
    for (const url of urls.filter((asset) => asset.endsWith('.svg'))) {
      const svg = readFileSync(join(PUBLIC_DIR, url), 'utf8');
      expect(svg, url).not.toMatch(unsafe);
    }
  });
});

describe('service worker precache', () => {
  it('fetches every background at install, so a season can change offline before it was viewed', () => {
    expect([...swPrecachedBackgrounds()].sort()).toEqual([...urls].sort());
  });

  it('adds the backgrounds to the app shell cache', () => {
    const source = readFileSync(join(PUBLIC_DIR, 'sw.js'), 'utf8');

    expect(source).toMatch(/SHELL_URLS = \[[^\]]*\.\.\.BACKGROUND_URLS/);
  });
});
