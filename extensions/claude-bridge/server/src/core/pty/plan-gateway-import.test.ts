import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const require = createRequire(import.meta.url)

// Prepare a genuinely cold CommonJS graph, including tsx's transforms, before
// assertions. A warm cache or the approval tests' session I/O mocks hide cycles.
const probe = [
  `require(${JSON.stringify(require.resolve('reflect-metadata'))})`,
  `const gateway = require(${JSON.stringify(fileURLToPath(new URL('./plan-mode-gateway.ts', import.meta.url)))})`,
  "require('node:assert/strict').equal(typeof gateway.runPlanModeTool, 'function')",
].join('\n')
// execFile's callback observes process close, including its inherited pipes.
// Do not confuse slow cold compilation with a failed import after 30 seconds.
const importError = await new Promise<Error | null>((resolve) => {
  execFile(
    process.execPath,
    ['--require', require.resolve('tsx/cjs'), '-e', probe],
    {
      windowsHide: true,
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)),
      },
    },
    (error) => resolve(error),
  )
})

it('loads the plan gateway before any session or approval code has been imported', () => {
  expect(importError).toBeNull()
}, 35_000)
