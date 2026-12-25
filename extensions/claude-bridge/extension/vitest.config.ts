import '../packages/test-support/setup.mjs'
import { hangGuards } from '../packages/test-support/hang-guards.mjs'
import { moduleCache } from '../packages/test-support/module-cache.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgeHostDependencies } from './build-packages.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))

export default {
  cacheDir: `${process.env.HOME}/.vite`,
  resolve: {
    // Ordered: the first match wins, and a plain key also matches its key
    // followed by a path, so the package's sub-entries come first.
    alias: [
      { find: '@kaminide/host-compat', replacement: path.resolve(dir, '../packages/host/shim/host-compat.ts') },
      // The host package's npm imports, from this application's dependencies.
      ...Object.entries(bridgeHostDependencies(dir)).map(([find, replacement]) => ({ find, replacement })),
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      { find: /^@kamin\/bridge-contracts\/(.+)$/, replacement: path.resolve(dir, '../packages/contracts') + '/$1.ts' },
      { find: /^@kamin\/bridge-agent-journal\/(.+)$/, replacement: path.resolve(dir, '../packages/agent-journal') + '/$1.ts' },
      { find: /^@kamin\/bridge-runtime\/(.+)$/, replacement: path.resolve(dir, '../packages/runtime') + '/$1.ts' },
      { find: /^@kamin\/bridge-browser-client\/(.+)$/, replacement: path.resolve(dir, '../packages/browser-client/src') + '/$1.ts' },
      { find: /^@kamin\/bridge-host\/(.+)$/, replacement: path.resolve(dir, '../packages/host') + '/$1.ts' },
      { find: '@kamin/bridge-submissions/navigation', replacement: path.resolve(dir, '../packages/submission-contract/navigation.ts') },
      { find: '@kamin/bridge-elicitation/fixtures', replacement: path.resolve(dir, '../packages/elicitation-contract/fixtures.ts') },
      { find: '@kamin/bridge-elicitation', replacement: path.resolve(dir, '../packages/elicitation-contract/index.ts') },
      { find: '@kamin/bridge-submissions/fixtures', replacement: path.resolve(dir, '../packages/submission-contract/fixtures.ts') },
      { find: '@kamin/bridge-submissions', replacement: path.resolve(dir, '../packages/submission-contract/index.ts') },
      { find: /^@kamin\/bridge-client\/(host|node|http|protocol|composer|transcript)$/, replacement: path.resolve(dir, '../packages/client') + '/$1.ts' },
      { find: /^@kamin\/bridge-client\/(session|host|transport)\/(.+)$/, replacement: path.resolve(dir, '../packages/client') + '/$1/$2' },
      { find: /^@kamin\/bridge-client$/, replacement: path.resolve(dir, '../packages/client/index.ts') },
    ],
  },
  test: {
    ...hangGuards,
    ...moduleCache('extension'),
    setupFiles: [fileURLToPath(new URL('../packages/test-support/setup.mjs', import.meta.url)), fileURLToPath(new URL('../packages/test-support/wait-limit.mjs', import.meta.url))],
    // The client library's own suite runs here: this host is its first consumer.
    include: ['build-packages.test.mjs', 'src/**/*.{test,spec}.ts', 'acceptance/**/*.test.ts', '../packages/client/test/**/*.test.ts', '../packages/host/**/*.{test,spec}.ts'],
    exclude: ['node_modules', 'dist', '../packages/host/test/**'],
    silent: 'passed-only',
  },
}
