import { home } from './chat-home.test-support'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, vi } from 'vitest'
import { wire } from '../../../test-support/native-format-map/protobuf'
import { resetDigestsForTests } from '../engine/transcript-digest'
import { antigravityDatabase } from '../pty/antigravity-database'
import type { LogItem } from './log-read'
import { resetManifestCacheForTests } from './manifest'
import { UnifiedLog } from './unified-log'

// A chat that changes its engine, and what each engine then reads of it.

vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

beforeEach(() => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
})
afterEach(() => {
  resetDigestsForTests()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
})

export function row(
  uuid: string,
  role: 'user' | 'assistant',
  text: string,
  { model, ...rest }: Record<string, unknown> = {},
): JsonlEntry {
  return {
    type: role,
    uuid,
    parentUuid: null,
    timestamp: '2026-12-05T10:01:00.000Z',
    message: { role, content: text, ...(model ? { model } : {}) },
    ...rest,
  } as JsonlEntry
}

/** The text of each step in the conversation Antigravity reads. */
export function readAgyStepTexts(nativeId: string): string[] {
  const db = new Database(antigravityDatabase(nativeId)!, { readonly: true })
  try {
    const rows = db.prepare('SELECT step_type, step_payload FROM steps ORDER BY idx').all() as Array<{
      step_type: number
      step_payload: Buffer
    }>
    return rows.map((r) => {
      const body = wire(r.step_payload).find((f) => f.number === (r.step_type === 14 ? 19 : 20))?.value as
        Buffer | undefined
      const text = body ? wire(body).find((f) => f.number === (r.step_type === 14 ? 2 : 1))?.value : undefined
      return Buffer.isBuffer(text) ? text.toString('utf8') : ''
    })
  } finally {
    db.close()
  }
}

export function claudeTextOf(entry: JsonlEntry): string {
  const c = entry.message?.content
  return typeof c === 'string' ? c : (c?.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n') ?? '')
}
