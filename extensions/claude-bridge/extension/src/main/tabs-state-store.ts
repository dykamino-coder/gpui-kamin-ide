import crypto from 'crypto'
import { bridgeStatePath } from '@kamin/bridge-host/main/bridge-state'
import { keepUnreadable, readJsonFile, UnreadableStateError, writeFileDurably } from '@kamin/bridge-host/main/durable-file'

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
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 8)
}

/** Throws when the list did not reach disk; the previous list stays intact. */
export function saveTabsState(tabs: PersistedTab[], token: string): void {
  if (!token) return
  const payload: PersistedState = { version: 1, tokenHash: hashToken(token), tabs }
  writeFileDurably(bridgeStatePath('tabs-state.json'), JSON.stringify(payload, null, 2))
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
  if (!parsed || parsed.version !== 1 || parsed.tokenHash !== hashToken(token)) return null
  return parsed.tabs
}