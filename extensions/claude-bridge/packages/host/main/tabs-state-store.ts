import { enqueueState, jsonChunks, replaceFile } from '../state-writer'
import crypto from 'crypto'
import { bridgeStatePath } from './bridge-state'
import { readForUpdate, readJsonFile, UnreadableStateError } from './durable-file'

export interface PersistedTab {
  id: string
  title: string
  cwd: string
  conversationId?: string
  pinned: boolean
  order: number
}

interface TabList {
  tokenHash: string
  tabs: PersistedTab[]
}

interface PersistedState extends TabList {
  version: 1
  /** The lists of the tokens used before, most recent first. */
  others?: TabList[]
}

const OTHER_TOKENS = 8

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 8)
}

function checkTabs(file: string, value: unknown): PersistedState {
  const state = value as PersistedState
  const list = (row: TabList) =>
    row && typeof row.tokenHash === 'string' && Array.isArray(row.tabs)
  if (state?.version !== 1 || !list(state) ||
      (state.others !== undefined && (!Array.isArray(state.others) || !state.others.every(list)))) {
    throw new UnreadableStateError(file, new Error('unexpected tab lists'), true)
  }
  return state
}

/** Throws when the list did not reach disk; the previous list stays intact. */
export async function saveTabsState(tabs: PersistedTab[], token: string): Promise<void> {
  if (!token) return
  const file = bridgeStatePath('tabs-state.json')
  const own = hashToken(token)
  const snapshot = tabs.map(tab => ({ ...tab }))
  await enqueueState(file, async () => {
    const saved = await readForUpdate(file, value => checkTabs(file, value))
    const others = saved ? [saved, ...(saved.others ?? [])]
      .filter(list => list.tokenHash !== own)
      .slice(0, OTHER_TOKENS)
      .map(({ tokenHash, tabs }) => ({ tokenHash, tabs })) : []
    const payload: PersistedState = { version: 1, tokenHash: own, tabs: snapshot, ...(others.length && { others }) }
    await replaceFile(file, jsonChunks(payload, true))
  }, own)
}

/** A missing list is empty. A failed read is reported, and only proven damage is set aside. */
export function loadTabsState(token: string): PersistedTab[] | null {
  if (!token) return null
  const file = bridgeStatePath('tabs-state.json')
  try {
    const value = readJsonFile(file)
    if (value === undefined) return null
    const parsed = checkTabs(file, value)
    const own = hashToken(token)
    return parsed.tokenHash === own ? parsed.tabs : (parsed.others?.find(list => list.tokenHash === own)?.tabs ?? null)
  } catch (error) {
    if (error instanceof UnreadableStateError && error.damaged) {
      // A pending save may have repaired it before we reach the front of the queue.
      void enqueueState(file, async () => { await readForUpdate(file, value => checkTabs(file, value)) })
        .catch(reason => console.warn('[bridge] Could not preserve saved tabs:', reason))
    }
    console.warn('[bridge] Saved tabs could not be read:', error instanceof Error ? error.message : error)
    throw error
  }
}
