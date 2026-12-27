import fs from 'node:fs/promises'
import { enqueueState, jsonChunks, replaceFile } from '../state-writer'
import crypto from 'crypto'
import { bridgeStatePath } from './bridge-state'
import { keepUnreadable, parseState, readJsonFile, UnreadableStateError } from './durable-file'

export interface PersistedTab {
  id: string
  title: string
  cwd: string
  conversationId?: string
  pinned: boolean
  order: number
}

interface PersistedState {
  version: 1
  tokenHash: string
  tabs: PersistedTab[]
  /** The lists of the tokens used before, most recent first. */
  others?: Array<{ tokenHash: string; tabs: PersistedTab[] }>
}

const OTHER_TOKENS = 8

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 8)
}

/** Throws when the list did not reach disk; the previous list stays intact. */
export async function saveTabsState(tabs: PersistedTab[], token: string): Promise<void> {
  if (!token) return
  const file = bridgeStatePath('tabs-state.json')
  const own = hashToken(token)
  const snapshot = tabs.map(tab => ({ ...tab }))
  await enqueueState(file, async () => {
    let others: PersistedState['others'] = []
    try {
      const saved = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as PersistedState | undefined
      if (saved?.version === 1 && Array.isArray(saved.tabs))
        others = [saved, ...(Array.isArray(saved.others) ? saved.others : [])]
          .filter(list => list.tokenHash !== own)
          .slice(0, OTHER_TOKENS)
          .map(({ tokenHash, tabs }) => ({ tokenHash, tabs }))
    } catch {
      // Damaged: there is no list to carry over, and this save makes it whole again.
    }
    const payload: PersistedState = { version: 1, tokenHash: own, tabs: snapshot, ...(others.length && { others }) }
    await replaceFile(file, jsonChunks(payload, true))
  }, own)
}

/** The saved tabs, or null when there are none for this token. An unreadable
 * file is moved aside (kept) and throws: it is not an empty list. */
export function loadTabsState(token: string): PersistedTab[] | null {
  if (!token) return null
  const file = bridgeStatePath('tabs-state.json')
  let parsed: PersistedState | undefined
  function check(value: unknown) {
    const parsed = value as PersistedState | undefined
    if (parsed !== undefined && (!parsed || typeof parsed !== 'object' ||
      (parsed.version === 1 && parsed.tokenHash === hashToken(token) && !Array.isArray(parsed.tabs)))) {
      throw new UnreadableStateError(file, new Error('unexpected content'))
    }
    return parsed
  }
  try {
    parsed = check(readJsonFile(file))
  } catch (error) {
    // Startup reads stay immediate. A pending save may repair the file
    // before the queue reaches this request to preserve damaged content.
    void enqueueState(file, async () => {
      const raw = await fs.readFile(file, 'utf8')
      try { check(parseState(file, raw)) }
      catch { await keepUnreadable(file) }
    }).catch(reason => console.warn('[bridge] Could not preserve saved tabs:', reason))
    console.warn('[bridge] Saved tabs could not be read:', error instanceof Error ? error.message : error)
    throw error
  }
  if (!parsed || parsed.version !== 1) return null
  const own = hashToken(token)
  return parsed.tokenHash === own ? parsed.tabs : (parsed.others?.find(list => list.tokenHash === own)?.tabs ?? null)
}