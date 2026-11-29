import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'global.css'), 'utf8');

const ruleFor = (selector: string): string =>
  css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('sync status summary layout', () => {
  it('reserves one line while empty instead of collapsing', () => {
    expect(css).not.toContain('.sync-status__summary:empty');
    expect(ruleFor('\\.sync-status__summary')).toMatch(/min-height:\s*1\.5em/);
    expect(ruleFor('\\.sync-status__summary')).not.toMatch(/display:\s*none/);
  });

  describe('safe-area spacing', () => {
    it('uses the greater of the minimum and each device inset', () => {
      const shell = ruleFor('\\.app-shell');
      expect(shell).toMatch(
        /padding-top:\s*max\(7px,\s*env\(safe-area-inset-top\)\)/,
      );
      expect(shell).toMatch(
        /padding-right:\s*max\(23px,\s*env\(safe-area-inset-right\)\)/,
      );
      expect(shell).toMatch(
        /padding-left:\s*max\(23px,\s*env\(safe-area-inset-left\)\)/,
      );
      expect(ruleFor('\\.app-scroll')).toMatch(
        /padding-bottom:\s*max\(1rem,\s*env\(safe-area-inset-bottom\)\)/,
      );
      expect(ruleFor('\\.offline-details__panel')).toMatch(
        /100vw\s*-\s*max\(23px,\s*env\(safe-area-inset-left\)\)\s*-\s*max\(23px,\s*env\(safe-area-inset-right\)\)/,
      );
    });
  });
});
