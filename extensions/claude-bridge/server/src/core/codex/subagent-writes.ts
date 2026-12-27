// A thread/list can take several RPCs and retries. A live session may
// already have written the child by the time we learn its id. Observe
// takeovers by parent journal, including writers from other sessions.
import path from 'node:path'
import { MAX_SUBAGENTS } from './codex-subagents'

type Listener = (id: string, writer?: object) => void
const listings = new Map<string, Set<Listener>>()

function key(name: string) {
  return process.platform === 'win32' ? name.toLowerCase() : name
}

export function noteLiveWrite(parent: string, id: string, writer?: object) {
  if (!listings.size) return
  const watchers = listings.get(key(path.resolve(parent)))
  if (watchers) for (const notify of watchers) notify(key(id), writer)
}

export function watchLiveWrites(parent: string, over?: AbortSignal, owner?: object) {
  const file = key(path.resolve(parent))
  const watchers = listings.get(file) ?? new Set<Listener>()
  const touched = new Set<string>()
  // A long outage can span many generations of children. Defer the rest
  // of this replay to the next resume if we cannot track all takeovers.
  let overflow = false
  const notify: Listener = (id, writer) => {
    // An overflowing writer still needs to recover its own refused events.
    if (owner && writer === owner) return
    if (touched.size < MAX_SUBAGENTS) touched.add(id)
    else if (!touched.has(id)) overflow = true
  }
  function close() {
    over?.removeEventListener('abort', close)
    if (watchers.delete(notify) && !watchers.size) listings.delete(file)
  }
  if (!over?.aborted) {
    watchers.add(notify)
    listings.set(file, watchers)
    over?.addEventListener('abort', close, { once: true })
  }
  return { has: (id: string) => overflow || touched.has(key(id)), close }
}
