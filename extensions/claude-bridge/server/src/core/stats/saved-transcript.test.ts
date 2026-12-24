import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { initSchema } from './database/schema'

const h = vi.hoisted(() => ({ root: '', db: undefined as unknown as DuckDBConnection }))
vi.mock('./database/lifecycle', () => ({ getDb: async () => h.db }))
vi.mock('../conversation/native-paths', async (original) => ({
  ...(await original<typeof import('../conversation/native-paths')>()),
  projectsDir: () => h.root,
}))
import { findSavedTranscript } from './saved-transcript'

const owner = { owns: (slug: string) => slug.startsWith('mine') }
let instance: DuckDBInstance
beforeEach(async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-transcript-'))
  instance = await DuckDBInstance.create(':memory:')
  h.db = await instance.connect()
  await initSchema(h.db)
})
afterEach(() => {
  h.db.disconnectSync()
  instance.closeSync()
  fs.rmSync(h.root, { recursive: true, force: true })
})

function transcript(slug: string, id: string): string {
  const file = path.join(h.root, slug, `${id}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'one record\n')
  return file
}
async function read(file: string, title: string, titleSource: string): Promise<void> {
  const id = path.basename(file, '.jsonl')
  await h.db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, title) VALUES (?, 't', 'u', '2026-01-01', ?)
     ON CONFLICT DO NOTHING`,
    [id, title],
  )
  await h.db.run(
    `INSERT INTO jsonl_offsets (file_path, last_offset, last_size, last_scanned_at, projection_state) VALUES (?, ?, ?, '', ?)`,
    [file, fs.statSync(file).size, fs.statSync(file).size, JSON.stringify({ titleSource })],
  )
}

it('takes the place and the name of a chat from the statistics, and searches only for an unread one', async () => {
  await read(transcript('theirs', 'chat'), 'Matrix', 'custom')
  expect(await findSavedTranscript('chat', owner)).toBeNull()

  const file = transcript('mine-1', 'chat')
  expect(await findSavedTranscript('chat', owner)).toEqual({ file })
  await read(file, 'Matrix', 'custom')
  expect(await findSavedTranscript('chat', owner)).toEqual({ file, customTitle: 'Matrix' })
  // Another chat's id can end with this one.
  await read(transcript('mine-1', 'other-chat'), 'Other', 'custom')
  expect(await findSavedTranscript('chat', owner)).toEqual({ file, customTitle: 'Matrix' })

  fs.appendFileSync(file, 'a newer record\n')
  expect(await findSavedTranscript('chat', owner)).toEqual({ file })
  fs.rmSync(file)
  expect(await findSavedTranscript('chat', owner)).toBeNull()
})

it('does not report a name the engine made', async () => {
  const file = transcript('mine-1', 'chat')
  await read(file, 'Topic', 'ai')
  expect(await findSavedTranscript('chat', owner)).toEqual({ file })
})
