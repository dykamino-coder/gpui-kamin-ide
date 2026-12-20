import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const require = createRequire(import.meta.url)

it('loads the plan gateway before any session or approval code has been imported', () => {
  // A warm module cache or the session I/O mocks in the approval tests hide cycles.
  const probe = [
    `require(${JSON.stringify(require.resolve('reflect-metadata'))})`,
    `const gateway = require(${JSON.stringify(fileURLToPath(new URL('./plan-mode-gateway.ts', import.meta.url)))})`,
    "require('node:assert/strict').equal(typeof gateway.runPlanModeTool, 'function')",
  ].join('\n')
  expect(() =>
    execFileSync(process.execPath, ['--require', require.resolve('tsx/cjs'), '-e', probe], {
      windowsHide: true,
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)),
      },
      timeout: 30_000,
      stdio: 'pipe',
    }),
  ).not.toThrow()
}, 35_000)
