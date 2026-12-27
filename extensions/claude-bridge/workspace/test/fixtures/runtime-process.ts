import { fixtureTemp } from './temp-env.js'
import { homeEnvironment } from '../../../packages/test-support/home-env.mjs'
import { endProcessTreeSync } from '@kamin/bridge-host/process-tree'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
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
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') endProcessTreeSync(child.pid)
      else child.kill()
      await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
    }
  })
  const exited = once(child, 'exit')
  const [ready] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10000) }).catch(cause => {
      throw new Error('Waiting for workspace runtime readiness', { cause })
    }),
    exited.then(([code, signal]) => {
      throw new Error(`Workspace fixture exited before readiness (${signal ?? code}). Check the workspace build.`)
    }),
  ]) as [{ origin: string }]
  assert.ok(ready.origin)
  return { child, exited, ready, runtimeOutput: () => output }
}

export async function initialConfig(root: string): Promise<string> {
  const configFile = path.join(root, 'storage', 'open-claude-bridge-config.json')
  // Startup publishes the in-memory connection before the first atomic rename.
  // Watch before checking existence so an immediate rename cannot be missed.
  const storage = fs.watch(path.dirname(configFile))
  try {
    const signal = AbortSignal.timeout(10_000)
    while (!fs.existsSync(configFile)) await once(storage, 'change', { signal })
  } finally { storage.close() }
  return configFile
}

export async function assertConfigReplies(root: string, runtimeOutput: () => string,
  invoke: (channel: string, args?: unknown[]) => Promise<any>) {
  const configFile = await initialConfig(root)
  function assertCredentialPrivate() {
    const stored = fs.readFileSync(configFile, 'utf8')
    assert.equal(JSON.parse(stored).config.token, '')
    assert.equal(stored.includes('synthetic-workspace-token'), false)
    assert.equal(runtimeOutput().includes('synthetic-workspace-token'), false, 'Runtime output must omit the credential')
  }
  assertCredentialPrivate()
  // The browser can send both frames in one turn. Each reply must stand
  // on its own, even when the process is stopped immediately afterwards.
  const save = invoke('set-config', [{ token: 'forged', serverUrl: 'ws://attacker.invalid', whisperModel: 'fixture' }])
  const read = invoke('get-config')
  const checkDisk = () => assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).config.whisperModel, 'fixture')
  const [saved, kept] = await Promise.all([
    save.then(reply => { checkDisk(); return reply.ok }),
    read.then(reply => { checkDisk(); return reply.result }),
  ])
  assert.equal(saved, true)
  assertCredentialPrivate()
  assert.deepEqual([kept.whisperModel, kept.serverUrl.includes('attacker'), kept.token], ['fixture', false, '[workspace credential]'])
  return { configFile, assertCredentialPrivate }
}
