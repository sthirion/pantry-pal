import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import './zodConfig';

describe('Zod configuration', () => {
  it('turns off the compiled parser, which would need eval', () => {
    expect(z.config().jitless).toBe(true);
  });

  it('is the first import of the app, so it runs before any schema is built', () => {
    const main = readFileSync(join(import.meta.dirname, 'main.tsx'), 'utf8');

    expect(main.match(/^import .*$/m)?.[0]).toBe("import './zodConfig';");
  });
});
