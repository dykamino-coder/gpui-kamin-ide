import { expect, it } from 'vitest'
import { runBoundedCommand } from './antigravity-catalog'

// Real processes: a command that exits while a descendant it started still
// holds the inherited stdout open. execFile alone settles only when that
// descendant closes the pipe, and the queue of agy commands would wait with it.
const LEFT_RUNNING_MS = 8_000
const script = [
  "const { spawn } = require('node:child_process')",
  // Detached and unref'd: the command itself exits at once, the descendant stays.
  `spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${LEFT_RUNNING_MS})'], { stdio: 'inherit', detached: true, windowsHide: true }).unref()`,
  "process.stdout.write('answer\\n')",
].join(';')

it('settles when the command exits although a descendant keeps its stdout open', async () => {
  const started = Date.now()
  const stdout = await runBoundedCommand(
    process.execPath,
    ['-e', script],
    { ...process.env } as Record<string, string>,
    {
      limitMs: 20_000,
      killGraceMs: 1_000,
      closeGraceMs: 300,
    },
  )
  expect(stdout).toBe('answer\n')
  expect(Date.now() - started).toBeLessThan(LEFT_RUNNING_MS / 2)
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
