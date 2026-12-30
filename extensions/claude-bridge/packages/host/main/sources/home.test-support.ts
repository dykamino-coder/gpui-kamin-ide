import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { listSource, takeFromSource } from './transfer'

/** A person's home folder that lives as long as one test. There is a space in
 *  it, as in the name of many people. */
export function testHome() {
  let folder = ''
  let root = ''
  const at = (file: string) => path.join(root, file)
  beforeEach(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sources-')))
    root = path.join(folder, 'Ivan Petrov')
    fs.mkdirSync(root)
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('KBRIDGE_HOME', '')
    vi.stubEnv('CODEX_HOME', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    fs.rmSync(folder, { recursive: true, force: true })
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

export async function takeListed(source: Parameters<typeof takeFromSource>[0], keys: readonly string[],
  progress?: Parameters<typeof takeFromSource>[2]) {
  const { revisions } = await listSource(source)
  return takeFromSource(source, keys, progress, revisions)
}
