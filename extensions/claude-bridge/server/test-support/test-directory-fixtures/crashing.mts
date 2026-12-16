import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it } from 'vitest'

it('lets the runner reclaim directories when the worker disappears', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-proof-'))
  fs.appendFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, `${directory}\n`)
  process.kill(process.pid, 'SIGKILL')
})
