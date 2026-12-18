import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, expect, it, vi } from 'vitest'
import { testDirectory, testDirectorySync } from '../test-directory.mts'

const hoisted = vi.hoisted(() => {
  const filesystem = require('node:fs') as typeof import('node:fs')
  const temporary = require('node:os') as typeof import('node:os')
  const paths = require('node:path') as typeof import('node:path')
  const directory = filesystem.mkdtempSync(paths.join(temporary.tmpdir(), 'bridge-test-home-'))
  filesystem.appendFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, `${directory}\n`)
  return directory
})
const created: string[] = [hoisted]
const remember = (directory: string | Buffer) => {
  const value = directory.toString()
  created.push(value)
  fs.appendFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, `${value}\n`)
}

afterAll(() => {
  for (const directory of created) expect(fs.existsSync(directory)).toBe(true)
})

it('preserves all creation APIs and cleanup ownership across module resets', async () => {
  const prefix = path.join(os.tmpdir(), 'bridge-test-home-')
  remember(testDirectorySync(prefix))
  remember(await testDirectory(prefix))
  remember(fs.mkdtempSync(prefix, { encoding: 'buffer' }))
  remember(await fs.promises.mkdtemp(prefix, { encoding: 'buffer' }))
  remember(await promisify(fs.mkdtemp)(prefix))
  await new Promise<void>((resolve, reject) =>
    fs.mkdtemp(prefix, { encoding: 'buffer' }, (error, directory) => {
      if (error) reject(error)
      else {
        remember(directory)
        resolve()
      }
    }),
  )
  vi.resetModules()
  const fresh = await import('../test-directory.mts')
  remember(fresh.testDirectorySync(prefix))
  const dynamic = await import('node:fs')
  remember(dynamic.mkdtempSync(prefix))
})
