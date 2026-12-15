import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { expect, it } from 'vitest'
import { runBoundedCommand } from './antigravity-catalog'

// Real processes: a command that exits while a descendant it started still
// holds the inherited stdout open. execFile alone settles only when that
// descendant closes the pipe, and the queue of agy commands would wait with it.
const LEFT_RUNNING_MS = 8_000
function commandWithDescendant(port: number) {
  // The test owns the other end of this socket. Hold the inherited pipes
  // until the assertion finishes, even when the command has already exited.
  const child = `setTimeout(() => process.exit(1), ${LEFT_RUNNING_MS}).unref()
    require('node:net').connect(${port}, '127.0.0.1').resume()`
  return [
    "const { spawn } = require('node:child_process')",
    `spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit', detached: true, windowsHide: true }).unref()`,
    "process.stdout.write('answer\\n')",
  ].join(';')
}

it('settles when the command exits although a descendant keeps its stdout open', async () => {
  const gate = createServer()
  let descendant: Socket | undefined
  gate.once('connection', (socket) => {
    descendant = socket
  })
  gate.listen(0, '127.0.0.1')
  await once(gate, 'listening')
  try {
    const address = gate.address()
    if (!address || typeof address === 'string') throw new Error('Expected loopback port')
    const started = Date.now()
    const [stdout] = await Promise.all([
      runBoundedCommand(
        process.execPath,
        ['-e', commandWithDescendant(address.port)],
        { ...process.env } as Record<string, string>,
        { limitMs: 20_000, killGraceMs: 1_000, closeGraceMs: 300 },
      ),
      once(gate, 'connection', { signal: AbortSignal.timeout(LEFT_RUNNING_MS / 2) }),
    ])
    expect(stdout).toBe('answer\n')
    expect(descendant?.destroyed).toBe(false)
    expect(Date.now() - started).toBeLessThan(LEFT_RUNNING_MS / 2)
  } finally {
    descendant?.destroy()
    gate.close()
  }
}, 20_000)

it('settles at its deadline when the command never exits', async () => {
  const started = Date.now()
  await expect(
    runBoundedCommand(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { ...process.env } as Record<string, string>,
      { limitMs: 300, killGraceMs: 300, closeGraceMs: 300 },
    ),
  ).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(5_000)
}, 20_000)
