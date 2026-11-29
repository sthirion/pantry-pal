import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface PackageManifest {
  name?: string;
  scripts?: Record<string, string>;
  workspaces?: string[];
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');

function missingLocalLinks(markdown: string): string[] {
  return [...markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !/^(?:https?:|mailto:|#)/i.test(target))
    .filter((target) => !existsSync(path.resolve(root, target.split('#')[0]!)));
}

function readManifest(directory: string): PackageManifest {
  return JSON.parse(
    readFileSync(path.join(root, directory, 'package.json'), 'utf8'),
  );
}

function missingScripts(markdown: string): string[] {
  const rootManifest = readManifest('.');
  const manifests = new Map(
    (rootManifest.workspaces ?? []).map((directory) => {
      const manifest = readManifest(directory);
      return [manifest.name, manifest] as const;
    }),
  );
  return [...markdown.matchAll(/npm run ([\w:-]+)([^\r\n`]*)/g)]
    .filter((match) => {
      const workspace = /--workspace=([\w@/-]+)/.exec(match[2]!)?.[1];
      const manifest = workspace ? manifests.get(workspace) : rootManifest;
      return !manifest?.scripts?.[match[1]!];
    })
    .map((match) => match[0]);
}

describe('README setup guidance', () => {
  it('links to existing local files', () => {
    expect(missingLocalLinks(readme)).toEqual([]);
  });

  it('identifies a broken local link', () => {
    expect(missingLocalLinks('[missing](./missing-readme-target.md)')).toEqual([
      './missing-readme-target.md',
    ]);
  });

  it('references package scripts that exist in their workspaces', () => {
    expect(missingScripts(readme)).toEqual([]);
    expect(missingScripts('npm run missing-script')).toEqual([
      'npm run missing-script',
    ]);
  });

  it('names each existing test suite with a valid selector', () => {
    const suites = [
      ...readme.matchAll(/node \.github\\scripts\\test\\test\.mjs (\w+)/g),
    ].map((match) => match[1]!);
    expect(new Set(suites)).toEqual(
      new Set(['unit', 'integration', 'frontend', 'e2e']),
    );
    for (const suite of suites) {
      expect(
        existsSync(
          path.join(
            root,
            '.github',
            'scripts',
            'test',
            'suites',
            `${suite}.json`,
          ),
        ),
        `Missing test suite: ${suite}`,
      ).toBe(true);
    }
  });
});
