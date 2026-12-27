import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import base from './vitest.config.ts'

const files = [
  'src/core/conversation/media-handoff.test.ts',
  'src/core/pty/mcp-tasks.integration.test.ts',
  'src/core/pty/mcp-interrupt.integration.test.ts',
  'src/core/pty/session-antigravity-rewind.e2e.test.ts',
  'src/core/pty/session-antigravity.e2e.test.ts',
]
const run = process.env.BRIDGE_LOAD_RUN
if (!run) throw new Error('Use npm run test:load')
const workers = run === 'serial' ? 1 : files.length
const dir = mkdtempSync(join(process.env.BRIDGE_TEST_ISOLATED_ROOT, 'ready-'))
const probe = run === 'probe'
// The probe exercises one case in each worker. Only the matrix is acceptance.
const sample =
  /avoids a full-size Buffer|acknowledges a subscription and sends|kills the process tree promptly.*modern call|confirms agy's rewind.*false, rewritten true|queues a message sent during a turn with its receipt/
const report = {
  // A collection or beforeAll failure must release the other files too.
  onTestModuleEnd(mod) {
    if (workers > 1 && !existsSync(join(dir, basename(mod.moduleId)))) writeFileSync(join(dir, 'aborted'), '')
  },
  onTestRunEnd(modules, errors, reason) {
    const missing = new Set(files)
    for (const mod of modules) {
      const file = mod.relativeModuleId.replaceAll('\\', '/')
      const tests = [...mod.children.allTests()]
      const passed = tests.filter((test) => test.result().state === 'passed')
      console.log(
        JSON.stringify({
          run,
          workers,
          file,
          passed: passed.length,
          total: tests.length,
          ms: Math.round(mod.diagnostic().duration),
          slowestMs: Math.max(0, ...tests.map((test) => Math.round(test.diagnostic()?.duration ?? 0))),
        }),
      )
      if (mod.ok() && passed.length && (probe ? passed.length === 1 : passed.length === tests.length))
        missing.delete(file)
    }
    if (missing.size || modules.length !== files.length || errors.length || reason !== 'passed') {
      process.exitCode = 1
      console.error('Incomplete load run', run, [...missing])
    }
  },
}

export default {
  ...base,
  test: {
    ...base.test,
    include: files,
    maxWorkers: workers,
    fileParallelism: workers > 1,
    isolate: true,
    retry: 0,
    allowOnly: false,
    ...(probe ? { testNamePattern: sample } : {}),
    provide: { gate: { dir, files, workers } },
    setupFiles: [...base.test.setupFiles, './test-support/load/start.mjs'],
    reporters: ['default', report],
  },
}
