import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'global.css'), 'utf8');

const ruleFor = (selector: string): string =>
  css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('wide two-pane layout', () => {
  it('scrolls each pane on its own while the shell scroll area stays still', () => {
    expect(ruleFor('\\.app-scroll:has\\(\\.app-main--split\\)')).toMatch(
      /overflow:\s*hidden/,
    );
    expect(ruleFor('\\.app-main--split')).toMatch(/height:\s*100cqh/);
    expect(ruleFor('\\.split-pane')).toMatch(/overflow-y:\s*auto/);
    expect(ruleFor('\\.split-pane')).toMatch(/min-height:\s*0/);
  });

  it('keeps the visible focus ring unclipped by the panes that scroll', () => {
    const ring = ruleFor('(?:^|\\n):focus-visible');
    expect(ring).toMatch(/outline:\s*3px solid var\(--color-focus\)/);
    expect(ring).toMatch(/outline-offset:\s*2px/);
    const inset = Number(
      /padding-inline:\s*(\d+)px/.exec(ruleFor('\\.split-pane'))?.[1],
    );
    expect(inset).toBeGreaterThanOrEqual(5);
    expect(ruleFor('\\.app-scroll:has\\(\\.app-main--split\\)')).toMatch(
      /padding-inline:\s*0/,
    );
    expect(ruleFor('\\.split-pane')).not.toMatch(/outline/);
  });

  it('marks the selected list with more than colour', () => {
    expect(ruleFor('\\.list-row--selected')).toMatch(/box-shadow:\s*inset/);
    expect(ruleFor('\\.list-row--selected \\.list-row__name')).toMatch(
      /text-decoration:\s*underline/,
    );
  });
});
describe('list tints', () => {
  it.each(['red', 'orange', 'green', 'teal', 'blue', 'purple'])(
    'maps the %s class to its theme token',
    (color) => {
      expect(ruleFor(`\\.tint--${color}`)).toMatch(
        new RegExp(`--tint:\\s*var\\(--tint-${color}\\)`),
      );
    },
  );

  it('fills a tinted row and the tinted title area, not only their text', () => {
    expect(ruleFor('\\.list-row\\.tint')).toMatch(
      /background:\s*var\(--tint\)/,
    );
    expect(ruleFor('\\.items-title-bar\\.tint')).toMatch(
      /background:\s*var\(--tint\)/,
    );
  });

  it('keeps the title area controls in place when tinted', () => {
    const tinted = ruleFor('\\.items-title-bar\\.tint');
    expect(tinted).toMatch(/margin-inline:\s*-8px/);
    expect(tinted).toMatch(/padding-inline:\s*8px/);
  });

  it('gives menu buttons, colour options included, a 44px touch target', () => {
    expect(ruleFor('\\.button')).toMatch(/min-height:\s*44px/);
    expect(ruleFor('\\.button')).toMatch(/min-width:\s*44px/);
  });

  it('lets a long colour menu scroll instead of leaving the viewport', () => {
    const panel = ruleFor('\\.items-title-bar__menu-panel');
    expect(panel).toMatch(/max-height:\s*calc\(100dvh/);
    expect(panel).toMatch(/overflow-y:\s*auto/);
  });
});

describe('forced colours', () => {
  const forced = css.slice(css.indexOf('@media (forced-colors: active)'));

  it('has a forced-colours block', () => {
    expect(css).toContain('@media (forced-colors: active)');
  });

  it('draws rows and the tinted title area with system colours and a 1px border', () => {
    expect(forced).toMatch(
      /\.list-row\.list-row,\s*\.list-row\.list-row\.tint,\s*\.items-title-bar\.items-title-bar\.tint\s*\{[^}]*border:\s*1px solid CanvasText[^}]*background:\s*Canvas[^}]*color:\s*CanvasText/,
    );
  });

  it('keeps the star and the check mark visible in the text colour', () => {
    expect(forced).toMatch(
      /\.items-title-bar__star,\s*\.list-row__star,\s*\.menu-option__check\s*\{[^}]*color:\s*CanvasText/,
    );
  });

  it('outlines focus with the Highlight colour', () => {
    expect(forced).toMatch(
      /:focus-visible\s*\{[^}]*outline-color:\s*Highlight/,
    );
  });

  it('keeps the count pill and the colour swatch visible without their fills', () => {
    expect(forced).toMatch(
      /\.count-pill\s*\{[^}]*border:\s*1px solid CanvasText/,
    );
    expect(forced).toMatch(
      /\.menu-option__swatch\.menu-option__swatch\s*\{[^}]*border-color:\s*CanvasText/,
    );
  });
});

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
