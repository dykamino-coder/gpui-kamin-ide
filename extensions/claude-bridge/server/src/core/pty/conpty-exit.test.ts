import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

// The fixture waits on the PTY owner's own end signal; the execFile limit only
// bounds a hang (a PTY whose worker or socket outlives it never ends).
it.runIf(process.platform === 'win32').each(['kill', 'early', 'exit'])(
  'ends the ConPTY process tree and releases its handles on %s',
  async (mode) => {
    const fixture = fileURLToPath(new URL('../../../test-support/conpty-exit.mjs', import.meta.url))
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', 'tsx', fixture, mode], {
      cwd: fileURLToPath(new URL('../../..', import.meta.url)),
      windowsHide: true,
      timeout: 20_000,
    })
    expect(stdout.trim()).toMatch(/stopped$/)
    expect(stderr).not.toContain('AttachConsole failed')
  },
  30_000,
)
