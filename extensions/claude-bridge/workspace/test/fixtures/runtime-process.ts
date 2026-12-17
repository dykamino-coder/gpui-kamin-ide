import { fixtureTemp } from './temp-env.js'
import { homeEnvironment } from '../../../packages/test-support/home-env.mjs'
import { endProcessTreeSync } from '../../../server/src/shared/process-tree.js'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export async function startRuntimeProcess(root: string, tmp: string, home: string, upstreamUrl: string,
  cleanup: Array<() => void | Promise<void>>,
  options: { mode?: 'browser' | 'slow-search'; offlineFetch?: boolean; searchPath?: string; jobRunner?: string } = {}) {
  const { mode = '', searchPath, jobRunner } = options
  const child = fork(fileURLToPath(new URL('./runtime-child.cjs', import.meta.url)), [root, upstreamUrl, mode, options.offlineFetch ? 'offline' : ''], {
    cwd: tmp, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { PATH: mode === 'slow-search' ? tmp : process.env.PATH, PATHEXT: process.env.PATHEXT, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
      ProgramFiles: process.env.ProgramFiles, CLAUDE_CODE_GIT_BASH_PATH: process.env.CLAUDE_CODE_GIT_BASH_PATH,
      ...homeEnvironment(home), ...fixtureTemp(tmp),
      KAMIN_SEARCH_PATH: searchPath, KAMIN_JOBRUN_EXE: jobRunner,
      KAMIN_CACHE_DIR: path.join(root, 'cache'), KAMIN_DISABLE_EXTERNAL_MCP: '1' },
  })
  // Keep output private; assertion messages never dump runtime logs/credentials.
  let output = ''
  child.stdout!.on('data', chunk => { output += chunk.toString() })
  child.stderr!.on('data', chunk => { output += chunk.toString() })
  // Subscribe before a synchronous Windows tree kill can emit exit. close also
  // guarantees that inherited pipes have released the fixture directory.
  const exited = once(child, 'exit')
  const closed = once(child, 'close')
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') endProcessTreeSync(child.pid)
      else child.kill()
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Workspace fixture did not close')), 5000)
      closed.then(() => { clearTimeout(timer); resolve() }, error => { clearTimeout(timer); reject(error) })
    })
  })
  const [ready] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10000) }),
    exited.then(([code, signal]) => {
      throw new Error(`Workspace fixture exited before readiness (${signal ?? code}). Check the workspace build.`)
    }),
  ]) as [{ origin: string }]
  assert.ok(ready.origin)
  return { child, exited, closed, ready, runtimeOutput: () => output }
}
