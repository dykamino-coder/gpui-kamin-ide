// Run outside Vitest so inherited helper stderr and timers belong to this PTY only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn as spawnPty } from 'node-pty'

if (process.argv[2] === 'shell') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', windowsHide: true })
  child.once('spawn', () => console.log('ready', child.pid))
} else {
  const pty = spawnPty(process.execPath, [process.argv[1], 'shell'])
  const { promise, resolve } = Promise.withResolvers()
  pty.onExit(resolve)
  let output = ''
  let childPid
  pty.onData((chunk) => {
    if (childPid) return
    output += chunk
    const match = /ready (\d+)\r?\n/.exec(output)
    if (match) {
      childPid = Number(match[1])
      pty.kill()
    }
  })
  await promise
  assert.ok(childPid > 0 && pty.pid > 0)
  for (const pid of [pty.pid, childPid]) {
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
        break
      }
      await delay(20)
    }
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  }
  console.log('stopped')
}
