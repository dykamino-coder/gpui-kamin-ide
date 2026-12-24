// Run outside Vitest so inherited helper stderr, handles and timers belong to
// this PTY only. `kill`: a shell with an inherited-stdio child is stopped.
// `exit`: a shell exits by itself and leaves a console-attached descendant.
// Both go through the server's PTY owner (src/core/pty/pty-lifetime.ts).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn as spawnPty } from 'node-pty'
import { ownPty, ptyEnded } from '../src/core/pty/pty-lifetime.ts'

const [, script, mode, role] = process.argv
// The natural exit leaves a non-Node descendant on the console (a Node child
// would end with its parent's job object): PowerShell starts it and exits.
const leaveDescendant =
  "$p = Start-Process -NoNewWindow -PassThru ping -ArgumentList '-n','30','127.0.0.1'; 'ready ' + $p.Id"
if (role === 'shell' && mode === 'early') {
  // Stopped at a random point of its start. A child of its own could be caught
  // half created: Windows then keeps it suspended for good, with no parent.
  setTimeout(() => {}, 8000)
} else if (role === 'shell') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', windowsHide: true })
  child.once('spawn', () => console.log('ready', child.pid))
} else {
  const resources = () =>
    process
      .getActiveResourcesInfo()
      .filter((kind) => ['PipeWrap', 'MessagePort', 'Worker'].includes(kind))
      .sort()
  const before = resources()
  const pty = ownPty(
    mode === 'exit'
      ? spawnPty('powershell.exe', ['-NoProfile', '-Command', leaveDescendant])
      : spawnPty(process.execPath, ['--import', 'tsx', script, mode, 'shell']),
  )
  const { promise, resolve } = Promise.withResolvers()
  pty.onExit(resolve)
  // `early`: stopped before the CLI was even connected or printed anything.
  if (mode === 'early') pty.kill()
  let output = ''
  let childPid
  pty.onData((chunk) => {
    if (childPid) return
    output += chunk
    const match = /ready (\d+)\D/.exec(output)
    if (!match) return
    childPid = Number(match[1])
    if (mode === 'kill') pty.kill()
  })
  await promise
  await ptyEnded(pty)
  assert.ok((mode === 'early' || childPid > 0) && pty.pid > 0, JSON.stringify(output))
  for (const pid of [pty.pid, childPid].filter(Boolean)) {
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
        break
      }
      await delay(20)
    }
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `process ${pid} outlived the PTY`)
  }
  // Nothing of the PTY keeps this process alive: no output worker, no conin socket.
  assert.deepEqual(resources(), before)
  console.log('stopped')
}
