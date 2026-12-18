import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

const root = path.join(os.tmpdir(), 'codex-navigation-memory')
let sequence = 0

export const navigationHome = () => path.join(root, String(++sequence))

/** Exercise the real journal serialization/publication without scheduling disk
 * operations in every navigation permutation. Unrelated I/O keeps using fs.
 * Real filesystem persistence is covered in navigation-store.test.ts. */
export function installNavigationFiles() {
  const files = new Map<string, string>()
  const owns = (file: unknown) => typeof file === 'string' && file.startsWith(`${root}${path.sep}`)
  const actual = {
    exists: fs.existsSync,
    mkdir: fs.mkdirSync,
    write: fs.writeFileSync,
    read: fs.readFileSync,
    rename: fs.renameSync,
  }
  vi.spyOn(fs, 'existsSync').mockImplementation((file) => (owns(file) ? files.has(String(file)) : actual.exists(file)))
  vi.spyOn(fs, 'mkdirSync').mockImplementation(((...args: Parameters<typeof fs.mkdirSync>) =>
    owns(args[0]) ? undefined : actual.mkdir(...args)) as typeof fs.mkdirSync)
  vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
    if (owns(file)) files.set(String(file), String(data))
    else actual.write(file, data, options)
  })
  vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (!owns(args[0])) return actual.read(...args)
    const value = files.get(String(args[0]))
    if (value === undefined) throw new Error(`Missing navigation journal: ${String(args[0])}`)
    return value
  }) as typeof fs.readFileSync)
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (!owns(from) || !owns(to)) return actual.rename(from, to)
    const value = files.get(String(from))
    if (value === undefined) throw new Error(`Missing navigation write: ${String(from)}`)
    files.set(String(to), value)
    files.delete(String(from))
  })
}
