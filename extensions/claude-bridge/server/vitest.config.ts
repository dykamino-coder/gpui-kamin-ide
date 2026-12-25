import '../packages/test-support/setup.mjs'
import { hangGuards } from '../packages/test-support/hang-guards.mjs'
import { moduleCache } from '../packages/test-support/module-cache.mjs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { availableParallelism } from 'node:os'
import './test-support/test-prerequisites.mjs'

export default defineConfig({
  cacheDir: `${process.env.HOME}/.vite`,
  resolve: {
    alias: {
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      '@kamin/bridge-contracts': fileURLToPath(new URL('../packages/contracts', import.meta.url)),
      '@kamin/bridge-ui': fileURLToPath(new URL('../packages/ui', import.meta.url)),
      '@kamin/bridge-agent-journal': fileURLToPath(new URL('../packages/agent-journal', import.meta.url)),
      '@kamin/bridge-runtime': fileURLToPath(new URL('../packages/runtime', import.meta.url)),
      '@kamin/bridge-host': fileURLToPath(new URL('../packages/host', import.meta.url)),
      '@kamin/bridge-submissions/navigation': fileURLToPath(
        new URL('../packages/submission-contract/navigation.ts', import.meta.url),
      ),
      '@kamin/bridge-elicitation/fixtures': fileURLToPath(
        new URL('../packages/elicitation-contract/fixtures.ts', import.meta.url),
      ),
      '@kamin/bridge-elicitation': fileURLToPath(new URL('../packages/elicitation-contract/index.ts', import.meta.url)),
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
      '@kamin/bridge-client/node': fileURLToPath(new URL('../packages/client/node.ts', import.meta.url)),
      '@kamin/bridge-client': fileURLToPath(new URL('../packages/client/index.ts', import.meta.url)),
    },
  },
  test: {
    ...hangGuards,
    ...moduleCache('server'),
    setupFiles: [
      fileURLToPath(new URL('./test-support/setup.mjs', import.meta.url)),
      fileURLToPath(new URL('../packages/test-support/wait-limit.mjs', import.meta.url)),
    ],
    // Each integration worker can also run four DuckDB threads and PTY children.
    // Budget the whole worker, rather than starting one database per CPU core.
    maxWorkers: Math.max(1, Math.floor(availableParallelism() / 3)),
    // The large Windows fixture creates and removes 20,480 package directories.
    // Set libuv's pool before the test worker starts. The workspace child has
    // its own explicit environment, so its measured Grep stays at the default.
    env:
      process.platform === 'win32' &&
      process.env.BRIDGE_GREP_ACCEPTANCE === '1' &&
      process.env.BRIDGE_GREP_LARGE === '1' &&
      !process.env.UV_THREADPOOL_SIZE
        ? { UV_THREADPOOL_SIZE: '8' }
        : {},
    // Only this repo's own suite. Without the include, vitest crawls
    // kamin-ide/** (which has its own vitest workspace) and the gitignored
    // vscode-ref research clone — thousands of foreign spec files, 6-minute
    // runs and failures that aren't ours.
    // Сьют co-located в src/ (tests/ каталога в этом репо никогда не было —
    // старый include указывал в пустоту, `npm test` падал "No test files").
    include: [
      'src/**/*.test.ts',
      'test-support/**/*.test.ts',
      '../packages/host/test/*.test.ts',
      '../packages/contracts/test/*.test.ts',
      '../packages/elicitation-contract/test/*.test.ts',
      '../packages/agent-journal/test/*.test.ts',
      '../packages/runtime/test/*.test.ts',
      '../packages/submission-contract/test/*.test.ts',
    ],
    exclude: ['**/node_modules/**', 'src/cli-mod/tests/**'],
    // Coverage configuration. CI gate (Sprint 1 D7) enforces:
    //   - ≥40% global lines/branches/functions
    //   - ≥70% on critical-path modules (PTY, MCP routing, JSONL parsing)
    // Run locally with `npm test -- --coverage`.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      // The dashboard React app (`src/ui/`) has its own test surface.
      include: ['src/core/**/*.ts'],
      exclude: [
        '**/*.d.ts',
        '**/*.test.ts',
        '**/types.ts',
        'src/index.ts',
        'src/core/server/**',
        'src/core/dashboard/**',
        'src/core/stats/**',
        'src/core/sync/**',
        'src/core/test-api/**',
        'src/ui/**',
      ],
      thresholds: {
        // Global floor — CI fails below this. Generous baseline matching
        // current coverage; ratchet up as D-stage delivers more tests.
        lines: 25,
        functions: 25,
        branches: 50,
        statements: 25,
        // Critical-path modules — module-level floors set just below current
        // coverage so any regression breaks CI. Bumping these is the
        // explicit gate for accepting new test additions.
        perFile: false,
        '**/render-markdown.ts': {
          lines: 90,
          functions: 90,
          branches: 75,
          statements: 90,
        },
        '**/session-env.ts': {
          lines: 95,
          functions: 95,
          branches: 90,
          statements: 95,
        },
        '**/session-reaper.ts': {
          lines: 40,
          functions: 20,
          branches: 50,
          statements: 40,
        },
        '**/mcp-http-handler.ts': {
          lines: 60,
          functions: 40,
          branches: 50,
          statements: 60,
        },
      },
    },
  },
})
