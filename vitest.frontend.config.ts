import { defineConfig } from 'vitest/config';
import { appVersionDefine } from './src/pantry-pal.Frontend/app-version.ts';

export default defineConfig({
  define: appVersionDefine,
  test: {
    include: [
      'src/pantry-pal.Frontend/**/*.test.ts',
      'src/pantry-pal.Frontend/**/*.test.tsx',
      'src/pantry-pal.Frontend/**/*.spec.ts',
      'src/pantry-pal.Frontend/**/*.spec.tsx',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'jsdom',
    setupFiles: ['src/pantry-pal.Frontend/src/test/setup.ts'],
    passWithNoTests: true,
    // No reporters, outputFile or watch: test.mjs passes --reporter=json and --outputFile.
  },
});
