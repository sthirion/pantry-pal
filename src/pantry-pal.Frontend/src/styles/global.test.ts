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
    const panel = ruleFor('\\.flyout__panel');
    expect(panel).toMatch(/max-height:\s*min\(calc\(100dvh/);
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
  it('collapses to no height while idle and drops down when it has a count', () => {
    expect(ruleFor('\\.sync-status')).toMatch(/grid-template-rows:\s*0fr/);
    expect(ruleFor('\\.sync-status--visible')).toMatch(
      /grid-template-rows:\s*1fr/,
    );
    expect(ruleFor('\\.sync-status__inner')).toMatch(/overflow:\s*hidden/);
    expect(ruleFor('\\.sync-status__summary')).not.toMatch(/min-height/);
  });

  it('does not animate for people who prefer reduced motion', () => {
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\.sync-status,\s*\.sync-status__offline\s*\{[^}]*transition:\s*none/,
    );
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
    });
  });
});

describe('frosted background', () => {
  it('blurs a pseudo-element, never .app-main itself', () => {
    expect(ruleFor('\\.app-shell--decorated \\.app-main')).not.toMatch(
      /backdrop-filter/,
    );
    expect(css).toMatch(
      /\.app-shell--decorated \.app-main::before[^{]*\{[^}]*backdrop-filter:\s*blur\(14px\)/,
    );
  });

  it('falls back to an opaque background without blur support or with reduced transparency', () => {
    expect(css).toMatch(/@supports not \(/);
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)');
  });
});

describe('flyout menu', () => {
  it('opens above the trigger when there is no room below', () => {
    expect(ruleFor('\\.flyout__panel--up')).toMatch(/bottom:\s*100%/);
  });

  it('sits above the sticky title bar and keeps a 44px item target', () => {
    expect(ruleFor('\\.flyout__panel')).toMatch(/z-index:\s*30/);
    expect(ruleFor('\\.flyout__item')).toMatch(/min-height:\s*44px/);
  });

  it('boxes each group and puts its name on the top border over the panel surface', () => {
    expect(ruleFor('\\.flyout__group')).toMatch(/border:\s*1px solid/);
    expect(ruleFor('\\.flyout__group')).toMatch(/border-radius/);
    const label = ruleFor('\\.flyout__label');
    expect(label).toMatch(/position:\s*absolute/);
    expect(label).toMatch(/background:\s*var\(--color-surface\)/);
  });
});

describe('row tap targets', () => {
  it('lets the item name button fill the row up to the menu button', () => {
    const toggle = ruleFor('\\.item-row__toggle');
    expect(toggle).toMatch(/flex:\s*1 1 0/);
    expect(toggle).toMatch(/align-self:\s*stretch/);
    expect(toggle).toMatch(/min-width:\s*0/);
    expect(ruleFor('\\.item-row')).toMatch(/padding:\s*0 0\.25rem 0 0/);
  });

  it('lets the list link fill the row height', () => {
    const link = ruleFor('\\.list-row \\.list-row__link');
    expect(link).toMatch(/flex:\s*1 1 0/);
    expect(link).toMatch(/align-self:\s*stretch/);
  });
});

describe('sticky title bars', () => {
  it('have no backing of their own at rest on the frosted panel, only while stuck', () => {
    expect(css).toMatch(
      /\.app-shell--decorated \.items-title-bar:not\(\.tint\),\s*\.app-shell--decorated \.split-pane \.lists-title-bar\s*\{[^}]*background:\s*transparent/,
    );
    expect(css).toMatch(
      /\.app-shell--decorated \.items-title-bar--stuck:not\(\.tint\),\s*\.app-shell--decorated \.split-pane \.lists-title-bar--stuck\s*\{[^}]*backdrop-filter:\s*blur/,
    );
  });
});

describe('offline notice', () => {
  it('slides with the status drawer, and just shows and hides for reduced motion', () => {
    expect(ruleFor('\\.sync-status')).toMatch(
      /transition:\s*grid-template-rows/,
    );
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\.sync-status,\s*\.sync-status__offline\s*\{[^}]*transition:\s*none/,
    );
  });

  it('shows the symbol tooltip on hover and on keyboard focus only', () => {
    expect(ruleFor('\\.status-icon__tip')).toMatch(/visibility:\s*hidden/);
    expect(css).toMatch(
      /\.status-icon:hover \.status-icon__tip,\s*\.status-icon:has\(:focus-visible\) \.status-icon__tip\s*\{[^}]*visibility:\s*visible/,
    );
  });

  it('draws the offline line in normal text with an amber stripe, and the stripe in a system colour for forced colours', () => {
    const line = ruleFor('(?:^|\\n)\\.sync-status__offline');
    expect(line).toMatch(/color:\s*var\(--color-text\)/);
    expect(line).toMatch(
      /border-inline-start:\s*4px solid var\(--color-warning\)/,
    );
    expect(css).toMatch(
      /\.sync-status__offline\s*\{\s*border-inline-start-color:\s*Mark/,
    );
  });
});
