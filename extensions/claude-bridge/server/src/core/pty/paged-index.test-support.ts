import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** A transcript with this text. */
export async function journal(text: string) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-index-'))
  dirs.push(dir)
  const file = join(dir, 'journal.jsonl')
  await writeFile(file, text)
  return file
}

/** The saved index of a transcript, kept in memory. */
export function memoryStore() {
  let data: Buffer | undefined
  return {
    valid: () => true,
    read: async () => data,
    write: async (bytes: Buffer) => {
      data = bytes
    },
  }
}
