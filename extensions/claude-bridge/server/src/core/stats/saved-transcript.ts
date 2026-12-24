// The transcript of a closed chat and the name a person gave it, from what the
// statistics already read. The files are searched only for a chat not read yet.
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { CostState } from '@kamin/bridge-contracts/engine-cost-projection'
import { projectsDir } from '../conversation/native-paths'
import type { ProjectOwner } from '../conversation/project-owner'
import { getDb } from './database/lifecycle'

export interface SavedTranscript {
  file: string
  /** The name a person gave the chat. Absent when it has none, or when the file
   *  has grown since it was read. */
  customTitle?: string
}

interface ReadRow {
  file_path: string
  last_size: bigint | number
  projection_state: string | null
  title: string | null
}

const SQL_READ = `
  SELECT o.file_path, o.last_size, o.projection_state, st.title
  FROM jsonl_offsets o LEFT JOIN session_tokens st ON st.session_id = $1
  WHERE ends_with(o.file_path, $2)
`

const sizeOf = (file: string): Promise<number | null> =>
  fsp.stat(file).then(
    ({ size }) => size,
    () => null,
  )

export async function findSavedTranscript(
  conversationId: string,
  owner: Pick<ProjectOwner, 'owns'>,
): Promise<SavedTranscript | null> {
  const name = `${conversationId}.jsonl`
  const db = await getDb()
  const read = (await db.runAndReadAll(SQL_READ, [conversationId, path.sep + name])).getRowObjects()
  for (const row of read as unknown as ReadRow[]) {
    const dir = path.dirname(row.file_path)
    if (path.dirname(dir) !== projectsDir() || !owner.owns(path.basename(dir))) continue
    const size = await sizeOf(row.file_path)
    if (size === null) continue
    const state = JSON.parse(row.projection_state ?? '{}') as Partial<CostState>
    const current = size === Number(row.last_size) && state.titleSource === 'custom' && !!row.title
    return { file: row.file_path, ...(current ? { customTitle: row.title! } : {}) }
  }
  const dirs = await fsp.readdir(projectsDir(), { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory() || !owner.owns(dir.name)) continue
    const file = path.join(projectsDir(), dir.name, name)
    if ((await sizeOf(file)) !== null) return { file }
  }
  return null
}
