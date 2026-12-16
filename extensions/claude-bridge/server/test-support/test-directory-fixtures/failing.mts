import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it, vi } from 'vitest'

const hoisted = vi.hoisted(() => {
  const fs = require('node:fs') as typeof import('node:fs')
  const os = require('node:os') as typeof import('node:os')
  const path = require('node:path') as typeof import('node:path')
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-files-'))
})

fs.appendFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, `${hoisted}\n`)
it('still cleans directories when a test throws', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-direct-'))
  fs.appendFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, `${directory}\n`)
  fs.writeFileSync(path.join(directory, 'locked-until-exit.txt'), 'fixture')
  throw new Error('intentional cleanup regression fixture')
})
