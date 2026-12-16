import '../packages/test-support/setup.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))

export default {
  cacheDir: `${process.env.HOME}/.vite`,
  resolve: {
    alias: {
      '@kaminide/host-compat': path.resolve(dir, 'src/shim/host-compat.ts'),
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      '@kamin/bridge-elicitation/fixtures': path.resolve(dir, '../packages/elicitation-contract/fixtures.ts'),
      '@kamin/bridge-elicitation': path.resolve(dir, '../packages/elicitation-contract/index.ts'),
      '@kamin/bridge-submissions/fixtures': fileURLToPath(
        new URL('../packages/submission-contract/fixtures.ts', import.meta.url),
      ),
      '@kamin/bridge-submissions': fileURLToPath(new URL('../packages/submission-contract/index.ts', import.meta.url)),
      '@kamin/bridge-client': fileURLToPath(new URL('../packages/client/index.ts', import.meta.url)),
    },
  },
  test: {
    fsModuleCachePath: `${process.env.HOME}/.vitest-cache`,
    setupFiles: [fileURLToPath(new URL('../packages/test-support/setup.mjs', import.meta.url))],
    // The client library's own suite runs here: this host is its first consumer.
    include: ['src/**/*.{test,spec}.ts', 'acceptance/**/*.test.ts', '../packages/client/test/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    silent: 'passed-only',
  },
}
