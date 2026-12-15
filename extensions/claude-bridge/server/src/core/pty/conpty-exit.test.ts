import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it.runIf(process.platform === 'win32')('stops the ConPTY shell and child without a failed helper', async () => {
  const fixture = fileURLToPath(new URL('../../../test-support/conpty-exit.mjs', import.meta.url))
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [fixture], {
    windowsHide: true,
    timeout: 4500,
  })
  expect(stdout.trim()).toBe('stopped')
  expect(stderr).not.toContain('AttachConsole failed')
})
