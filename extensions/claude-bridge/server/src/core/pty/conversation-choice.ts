// What a person chose for one conversation: a model, a level of effort.
//
// A live switch changes the running CLI and nothing else. When the process is
// started again before the next answer, the transcript still names the previous
// value. So the choice is kept next to the other server state, and wins over the
// transcript only while it is newer than the last recorded answer: an answer
// names what the CLI really used, and a stale choice must not override it.

import path from 'path'

import { getDataDir } from '../stats/database/lifecycle'
import { acceptedWrite, cancelWrite } from '../utils/accepted-write'
import { readJsonStore, writeJsonStore } from '../utils/json-store'

/** `at` is the ISO time of the choice, compared against the last answer. */
type Choice<Key extends string> = Record<Key, string> & { at: string }

/** Bounded: the file is rewritten whole, and a runaway number of conversations
 *  must not turn it into a multi-megabyte parse on every session start. */
const MAX_ENTRIES = 2000

/** The choices kept under `key` in `<key>-selection.json`; `accepts` tells a usable value. */
export function conversationChoices<Key extends string>(key: Key, accepts: (value: unknown) => boolean) {
  type Store = Record<string, Choice<Key>>
  const fileOf = () => path.join(getDataDir(), `${key}-selection.json`)
  const load = (): Store => readJsonStore<Choice<Key>>(fileOf())
  const choice = (value: string, at: string) => ({ [key]: value, at }) as Choice<Key>

  function remember(conversationId: string, value: string, at = new Date(), prepared?: Store): void {
    if (!conversationId || !accepts(value)) return
    const file = fileOf()
    void acceptedWrite(file + ':' + conversationId, () => {
      const store = prepared ?? load()
      prepared = undefined
      store[conversationId] = choice(value, at.toISOString())
      const ids = Object.keys(store)
      if (ids.length > MAX_ENTRIES) {
        // Oldest choices go first; they are the ones whose conversations have had
        // the most chances to record an answer of their own.
        ids
          .sort((a, b) => ((store[a]?.at ?? '') < (store[b]?.at ?? '') ? -1 : 1))
          .slice(0, ids.length - MAX_ENTRIES)
          .forEach((id) => delete store[id])
      }
      writeJsonStore(file, store)
    })
  }

  /** Reads the store now, so that a store that cannot be read refuses the change before the CLI takes it. */
  function prepare(conversationId: string, value: string): () => void {
    const store = load()
    return () => remember(conversationId, value, new Date(), store)
  }

  function read(conversationId: string): Choice<Key> | null {
    if (!conversationId) return null
    const entry = load()[conversationId]
    if (!entry || !accepts(entry[key])) return null
    return choice(entry[key], typeof entry.at === 'string' ? entry.at : '')
  }

  function forget(conversationId: string): void {
    if (!conversationId) return
    const file = fileOf()
    cancelWrite(file + ':' + conversationId)
    const store = load()
    if (!(conversationId in store)) return
    delete store[conversationId]
    writeJsonStore(file, store)
  }

  /** What a resumed conversation starts with. Null leaves the caller's default. */
  function forResume(
    conversationId: string,
    transcript: (Record<Key, string> & { timestamp: string }) | null,
  ): string | null {
    const chosen = read(conversationId)
    const recorded = transcript && accepts(transcript[key]) ? transcript : null
    if (!chosen) return recorded?.[key] ?? null
    if (!recorded?.timestamp || !chosen.at) return chosen[key]
    return recorded.timestamp > chosen.at ? recorded[key] : chosen[key]
  }

  return { remember, prepare, read, forget, forResume }
}
