import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TestProject } from 'vitest/node'

const knownPrefixes = [
  'bridge-test-home-',
  'lifecycle-proof-',
  'hook-direct-',
  'lifecycle-files-',
  'kamin-storage-',
  'bridge-agy-',
  'fmtmap1-test-',
]
type Entry = { directory: string; prefix: string }
const canonical = (value: string) => path.resolve(value).replace(/^\\\\\?\\/, '')

function directories(root: string): string[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
}

function readEntries(registry: string): Entry[] {
  return fs.readdirSync(registry).flatMap((file) => {
    if (!file.endsWith('.jsonl')) throw new Error(`Unexpected test-directory journal: ${file}`)
    return fs
      .readFileSync(path.join(registry, file), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const entry: unknown = JSON.parse(line)
        if (
          !entry ||
          typeof entry !== 'object' ||
          !('directory' in entry) ||
          !('prefix' in entry) ||
          typeof entry.directory !== 'string' ||
          typeof entry.prefix !== 'string' ||
          !path.isAbsolute(entry.directory) ||
          !path.isAbsolute(entry.prefix) ||
          canonical(path.dirname(entry.directory)) !== canonical(path.dirname(entry.prefix)) ||
          !canonical(entry.directory).startsWith(canonical(entry.prefix)) ||
          canonical(entry.directory).length !== canonical(entry.prefix).length + 6
        ) {
          throw new Error('Invalid test-directory ownership record')
        }
        return { directory: entry.directory, prefix: entry.prefix }
      })
  })
}

export default function setup(project: TestProject): () => Promise<void> {
  const root = os.tmpdir()
  const before = directories(root)
  const registry = fs.mkdtempSync(path.join(root, 'bridge-test-cleanup-'))
  project.provide('testDirectoryRegistry', registry)
  return async () => {
    const entries = readEntries(registry)
    const failures: unknown[] = []
    for (const directory of [...new Set(entries.map((entry) => entry.directory))].reverse()) {
      try {
        await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      } catch (error) {
        failures.push(error)
      }
    }
    await fs.promises.rm(registry, { recursive: true, force: true })
    const prefixes = new Set(knownPrefixes)
    for (const entry of entries) {
      if (canonical(path.dirname(entry.prefix)) === canonical(root)) prefixes.add(path.basename(entry.prefix))
    }
    const after = directories(root)
    for (const prefix of prefixes) {
      const count = (names: string[]) => names.filter((name) => name.startsWith(prefix)).length
      if (count(after) > count(before)) failures.push(new Error(`TEMP ${prefix}: ${count(before)} -> ${count(after)}`))
    }
    console.info(
      `Test TEMP check: ${prefixes.size} prefixes, ${entries.length} directories; no growth: ${!failures.length}`,
    )
    if (failures.length) throw new AggregateError(failures, 'Test temporary directories leaked')
  }
}
