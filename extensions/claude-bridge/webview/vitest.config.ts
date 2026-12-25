import '../packages/test-support/setup.mjs'
import { hangGuards } from '../packages/test-support/hang-guards.mjs'
import { moduleCache } from '../packages/test-support/module-cache.mjs'
import { fileURLToPath } from 'node:url'

export default {
  cacheDir: `${process.env.HOME}/.vite`,
  // Same alias as vite.config.ts, so tests can import real renderer modules
  // (JsonlEntry → … → theme) instead of re-implementing their decisions.
  resolve: {
    alias: {
      '@bridge/storage': fileURLToPath(new URL('./src/lib/storage.ts', import.meta.url)),
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      '@kamin/bridge-contracts': fileURLToPath(new URL('../packages/contracts', import.meta.url)),
      '@kamin/bridge-ui': fileURLToPath(new URL('../packages/ui', import.meta.url)),
      '@kamin/bridge-agent-journal': fileURLToPath(new URL('../packages/agent-journal', import.meta.url)),
      '@kamin/bridge-browser-client': fileURLToPath(new URL('../packages/browser-client/src', import.meta.url)),
      '@kamin/bridge-submissions/navigation': fileURLToPath(
        new URL('../packages/submission-contract/navigation.ts', import.meta.url),
      ),
      '@kamin/bridge-submissions/fixtures': fileURLToPath(
        new URL('../packages/submission-contract/fixtures.ts', import.meta.url),
      ),
      '@kamin/bridge-submissions': fileURLToPath(new URL('../packages/submission-contract/index.ts', import.meta.url)),
      '@kamin/bridge-client/composer': fileURLToPath(new URL('../packages/client/composer.ts', import.meta.url)),
      '@kamin/bridge-client/protocol': fileURLToPath(new URL('../packages/client/protocol.ts', import.meta.url)),
      '@kamin/bridge-client/http': fileURLToPath(new URL('../packages/client/http.ts', import.meta.url)),
      '@kamin/bridge-client/transcript': fileURLToPath(new URL('../packages/client/transcript.ts', import.meta.url)),
      '@kamin/bridge-client/chat-view': fileURLToPath(new URL('../packages/client/chat-view.ts', import.meta.url)),
      '@kamin/bridge-client/session': fileURLToPath(new URL('../packages/client/session', import.meta.url)),
      '@kamin/bridge-client/host': fileURLToPath(new URL('../packages/client/host', import.meta.url)),
      '@kamin/bridge-client/transport': fileURLToPath(new URL('../packages/client/transport', import.meta.url)),
      '@kamin/bridge-client': fileURLToPath(new URL('../packages/client/index.ts', import.meta.url)),
    },
  },
  // Tests with hoisted mocks import the sibling browser client and server.
  // Keep the same root when running outside a full workspace checkout.
  server: { fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] } },
  test: {
    ...hangGuards,
    ...moduleCache('webview'),
    setupFiles: [fileURLToPath(new URL('../packages/test-support/setup.mjs', import.meta.url)), fileURLToPath(new URL('../packages/test-support/wait-limit.mjs', import.meta.url))],
    include: ['src/**/*.{test,spec}.{ts,tsx}', '../packages/ui/test/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    silent: 'passed-only',
  },
}
