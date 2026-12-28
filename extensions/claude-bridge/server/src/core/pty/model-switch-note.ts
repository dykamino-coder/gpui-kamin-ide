// Live session model-switch notes for in-place switches (Claude `/model`, or
// Codex fallback when native thread injection is unavailable). Kept as a leaf
// module so session-io does not pull engine drivers.
//
// Persisted on disk by conversation id so an undelivered notice survives
// effort-only restarts, hibernation, and server restarts.

import path from 'node:path'
import type { PtySession } from '../types/pty'
import { CONTEXT_TAG } from '../engine/context-block'
import { getDataDir } from '../stats/database/lifecycle'
import { acceptedWrite } from '../utils/accepted-write'
import { readJsonStore, writeJsonStore } from '../utils/json-store'
import { heldNoticesOf } from './claude-held-notices'

const pendingNotes = new WeakMap<PtySession, string[]>()
const MAX_ENTRIES = 500

type Store = Record<string, string[]>

let cachedStore: Store | null = null
let cachedPath: string | null = null

function noteKey(session: PtySession): string | null {
  return session.conversation?.id ?? session.cliConversationId ?? null
}

function storePath(): string {
  return path.join(getDataDir(), 'model-switch-notes.json')
}

/** Load the persisted store once per data dir and serve subsequent reads from memory. */
function getStore(): Store {
  const file = storePath()
  if (cachedStore === null || cachedPath !== file) {
    cachedStore = readJsonStore<string[]>(file)
    cachedPath = file
  }
  return cachedStore
}

/** Test seam: drop the in-memory cache to simulate a fresh server process. */
export function resetModelSwitchNoteCacheForTests(): void {
  cachedStore = null
  cachedPath = null
}

export function prepareModelNotices(): void {
  getStore()
}

function writeStore(store: Store): void {
  const file = storePath()
  cachedStore = store
  cachedPath = file
  const keys = Object.keys(store)
  if (keys.length > MAX_ENTRIES) for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete store[k]
  void acceptedWrite(file, () => writeJsonStore(file, store))
}

/** Queue a synthetic switch notice for the live CLI's next user message. */
export function noteLiveModelSwitch(session: PtySession, notice: string): void {
  const key = noteKey(session)
  if (key) {
    const store = getStore()
    const list = Array.isArray(store[key]) ? store[key]! : []
    list.push(notice)
    store[key] = list
    writeStore(store)
  }
  const list = pendingNotes.get(session) ?? []
  list.push(notice)
  pendingNotes.set(session, list)
}

/** Forget pending live notices (e.g., on model-changing process respawn). */
export function forgetLiveModelSwitch(session: PtySession): void {
  const key = noteKey(session)
  const store = key ? getStore() : undefined
  pendingNotes.delete(session)
  if (!key || !store || !(key in store)) return
  delete store[key]
  writeStore(store)
}

/** A deleted conversation's undelivered notices (its ids: logical and native). */
export function forgetModelSwitchNotes(conversationIds: Iterable<string>): void {
  const store = getStore()
  let changed = false
  for (const id of conversationIds) {
    if (!Object.hasOwn(store, id)) continue
    delete store[id]
    changed = true
  }
  if (changed) writeStore(store)
}

/** Hidden `<bridge-context>` carrying the switches this turn's model was not told of;
 *  null for slash commands or when none are queued. */
export function peekModelSwitchNote(
  session: PtySession,
  userText: string,
): { text: string; accepted: () => void } | null {
  if (userText.trimStart().startsWith('/')) return null
  const key = noteKey(session)
  const persisted = key ? getStore()[key] : undefined
  const mem = pendingNotes.get(session)
  const list = (persisted?.length ? persisted : mem) ?? []
  // Switches the transcript was resumed after come first: they are older.
  const held = heldNoticesOf(session)
  if (!list.length && !held.texts.length) return null
  const count = list.length
  const text = [`<${CONTEXT_TAG}>`, ...held.texts, ...list, `</${CONTEXT_TAG}>`].join('\n')
  return {
    text,
    accepted: () => {
      held.accepted()
      const current = pendingNotes.get(session)
      if (current) {
        current.splice(0, count)
        if (current.length === 0) pendingNotes.delete(session)
      }
      if (key) {
        const store = getStore()
        const saved = store[key]
        if (Array.isArray(saved)) {
          saved.splice(0, count)
          if (saved.length === 0) delete store[key]
          writeStore(store)
        }
      }
    },
  }
}
