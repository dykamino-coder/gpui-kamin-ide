import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'

it('loads the plan gateway before any session or approval code has been imported', () => {
  // A warm module cache or the session I/O mocks in the approval tests hide cycles.
  const probe = [
    "require('reflect-metadata')",
    "const gateway = require('./src/core/pty/plan-mode-gateway.ts')",
    "require('node:assert/strict').equal(typeof gateway.runPlanModeTool, 'function')",
  ].join('\n')
  expect(() =>
    execFileSync(process.execPath, ['--require', 'tsx/cjs', '-e', probe], {
      windowsHide: true,
      timeout: 30_000,
      stdio: 'pipe',
    }),
  ).not.toThrow()
}, 35_000)
