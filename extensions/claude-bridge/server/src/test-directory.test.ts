import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { testDirectorySync } from '../test-support/test-directory.mts'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('..', import.meta.url))

it.each(['passing', 'failing', 'crashing'])(
  'cleans directories from a %s test file without deleting existing paths',
  async (fixture) => {
    const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-directory-regression-'))
    const tempRoot = path.join(home, 'temp')
    const records = path.join(home, 'created.txt')
    const existing = path.join(tempRoot, 'bridge-test-home-existing')
    fs.mkdirSync(existing, { recursive: true })
    fs.writeFileSync(path.join(existing, 'keep.txt'), 'untouched')
    let status = 0
    let output: string
    try {
      const result = await execute(
        process.execPath,
        ['node_modules/vitest/vitest.mjs', 'run', '--config', 'test-support/test-directory-fixture.config.mts'],
        {
          cwd: root,
          windowsHide: true,
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            TEMP: tempRoot,
            TMP: tempRoot,
            TMPDIR: tempRoot,
            BRIDGE_DIRECTORY_RECORDS: records,
            BRIDGE_DIRECTORY_FIXTURE: fixture,
          },
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      )
      output = result.stdout + result.stderr
    } catch (error) {
      const failure = error as Error & { code?: number; stdout?: string; stderr?: string }
      status = failure.code ?? 1
      output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`
    }
    expect(status, output).toBe(fixture === 'passing' ? 0 : 1)
    expect(output).toContain('no growth: true')
    expect(output).toContain('File cleanup or crash recovery: true')
    const directories = fs.readFileSync(records, 'utf8').trim().split('\n')
    expect(directories.length).toBeGreaterThan(0)
    for (const directory of directories) expect(fs.existsSync(directory), directory).toBe(false)
    expect(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8')).toBe('untouched')
  },
  40_000,
)
