import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { removeSessionHome } from '../../../test-support/session-home'

it('stops a recorded relay before removing its session home and PID ledger', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 's-'))
  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready'); setInterval(() => {}, 1000)"], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const exited = once(child, 'exit')
  try {
    await once(child.stdout!, 'data')
    const nested = path.join(home, 'hooks')
    await mkdir(nested)
    // An interrupted writer can leave an empty ledger; the name owns the PID.
    await writeFile(path.join(nested, `fake-relay-${child.pid}.pid`), '')
    await removeSessionHome(home)
    expect(() => process.kill(child.pid!, 0)).toThrow()
    await expect(removeSessionHome(home)).resolves.toBeUndefined()
  } finally {
    child.kill()
    await exited
    await rm(home, { recursive: true, force: true })
  }
})
