import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'], environment: 'node' },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['test/helpers/isolateGit.ts'],
          // Git starts many processes, and more workers than this only compete for them.
          maxWorkers: 6,
          sequence: { groupOrder: 1 },
          // Generous, because a busy computer starts processes slowly. It only has to catch a hang.
          testTimeout: 400_000,
          hookTimeout: 60_000,
        },
      },
      {
        // The same element factory as in the build.
        oxc: { jsx: { runtime: 'automatic', importSource: 'shown-jsx' } },
        resolve: { alias: { 'shown-jsx': fileURLToPath(new URL('webview/src/jsx', import.meta.url)) } },
        test: {
          name: 'webview',
          include: ['test/webview/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['test/webview/setup.ts'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'webview/src/**/*.{ts,tsx}'],
      // The vscode layer only runs inside VS Code. test/e2e covers it.
      exclude: ['src/vscode/**', 'webview/src/main.tsx', 'src/shared/{types,protocol}.ts'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: { statements: 90, branches: 85, functions: 90, lines: 90 },
    },
  },
});
