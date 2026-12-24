import crypto from 'crypto'
import { bridgeStatePath } from './bridge-state'
import { keepUnreadable, readJsonFile, UnreadableStateError, writeFileDurably } from './durable-file'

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
export function saveTabsState(tabs: PersistedTab[], token: string): void {
  if (!token) return
  const file = bridgeStatePath('tabs-state.json')
  const own = hashToken(token)
  let others: PersistedState['others'] = []
  try {
    const saved = readJsonFile(file) as PersistedState | undefined
    if (saved?.version === 1 && Array.isArray(saved.tabs))
      others = [saved, ...(Array.isArray(saved.others) ? saved.others : [])]
        .filter(list => list.tokenHash !== own)
        .slice(0, OTHER_TOKENS)
        .map(({ tokenHash, tabs }) => ({ tokenHash, tabs }))
  } catch {
    // Damaged: there is no list to carry over, and this save makes it whole again.
  }
  const payload: PersistedState = { version: 1, tokenHash: own, tabs, ...(others.length && { others }) }
  writeFileDurably(file, JSON.stringify(payload, null, 2))
}

/** The saved tabs, or null when there are none for this token. An unreadable
 * file is moved aside (kept) and throws: it is not an empty list. */
export function loadTabsState(token: string): PersistedTab[] | null {
  if (!token) return null
  const file = bridgeStatePath('tabs-state.json')
  let parsed: PersistedState | undefined
  try {
    parsed = readJsonFile(file) as PersistedState | undefined
    if (parsed !== undefined && (!parsed || typeof parsed !== 'object' ||
      (parsed.version === 1 && parsed.tokenHash === hashToken(token) && !Array.isArray(parsed.tabs)))) {
      throw new UnreadableStateError(file, new Error('unexpected content'))
    }
  } catch (error) {
    const kept = keepUnreadable(file)
    console.warn(`[bridge] Saved tabs could not be read${kept ? `; kept as ${kept}` : ''}:`, error instanceof Error ? error.message : error)
    throw error
  }
  if (!parsed || parsed.version !== 1) return null
  const own = hashToken(token)
  return parsed.tokenHash === own ? parsed.tabs : (parsed.others?.find(list => list.tokenHash === own)?.tabs ?? null)
}