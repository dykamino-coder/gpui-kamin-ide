import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))

export default {
  resolve: {
    alias: {
      '@kaminide/host-compat': path.resolve(dir, 'src/shim/host-compat.ts'),
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      '@kamin/bridge-contracts': fileURLToPath(new URL('../packages/contracts', import.meta.url)),
      '@kamin/bridge-submissions/navigation': fileURLToPath(new URL('../packages/submission-contract/navigation.ts', import.meta.url)),
      '@kamin/bridge-submissions/fixtures': fileURLToPath(new URL('../packages/submission-contract/fixtures.ts', import.meta.url)),
      '@kamin/bridge-submissions': fileURLToPath(new URL('../packages/submission-contract/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/*.{test,spec}.ts', 'acceptance/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    silent: 'passed-only',
  },
}
