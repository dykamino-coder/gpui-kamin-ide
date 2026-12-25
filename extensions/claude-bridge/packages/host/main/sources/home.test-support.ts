import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { listSource } from './transfer'

/** A person's home folder that lives as long as one test. */
export function testHome() {
  let root = ''
  const at = (file: string) => path.join(root, file)
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sources-'))
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('KBRIDGE_HOME', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return {
    at,
    put(file: string, value: unknown) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true })
      fs.writeFileSync(at(file), typeof value === 'string' ? value : JSON.stringify(value))
    },
    text: (file: string) => fs.readFileSync(at(file), 'utf8'),
    json: (file: string) => JSON.parse(fs.readFileSync(at(file), 'utf8')),
    /** `name: state` of everything there is to bring. */
    async states() {
      return Object.fromEntries((await listSource('claude')).items.map(({ kind, name, state }) => [`${kind} ${name}`, state]))
    },
    async keys(wanted: (name: string) => boolean = () => true) {
      return (await listSource('claude')).items.filter(({ kind, name }) => wanted(`${kind} ${name}`)).map(({ key }) => key)
    },
  }
}
