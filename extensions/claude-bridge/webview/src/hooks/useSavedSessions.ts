import { useEffect, useCallback, useState } from 'preact/hooks'
import type { KaminBridgeApi, SavedSession } from '@kamin/bridge-contracts/types'
import { savedSessionsSignal } from '../signals/saved-sessions'
import { showToast } from '../signals/toasts'
import { ownErrors } from '../lib/own-errors'

interface DeleteBridge extends Pick<KaminBridgeApi, 'removeSavedSession'> {
  /** An older host has no such call, or answers it with nothing. */
  deleteSessionData?(conversationId: string): Promise<{ ok: boolean; error?: string } | undefined>
}

/** Deletes a conversation on the server first; the saved entry goes only once
 *  the server confirms (the host's library deletion also drops the server's
 *  statistics of it). A failed deletion (an engine could not drop its own
 *  copy) keeps the conversation: the entry comes back and the user is told. */
export async function deleteConversation(bridge: DeleteBridge, conversationId: string, reload: () => Promise<void>): Promise<boolean> {
  let result: { ok: boolean; error?: string } | undefined
  try {
    result = bridge.deleteSessionData ? await ownErrors(bridge).deleteSessionData!(conversationId) : { ok: true }
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : 'The conversation was not deleted.' }
  }
  // A host that predates the reply resolves with nothing: as before, local removal.
  if (result && !result.ok) {
    showToast({ type: 'error', title: 'Conversation not deleted', message: result.error ?? 'The conversation was not deleted.' })
    await reload()
    return false
  }
  await bridge.removeSavedSession(conversationId)
  return true
}

/** Conversations the user is deleting: a list read meanwhile still has them. */
const deleting = new Set<string>()

interface UseSavedSessionsResult {
  savedSessions: SavedSession[]
  loaded: boolean
  reload: () => Promise<void>
  removeSaved: (conversationId: string) => void
  removeSavedBatch: (conversationIds: string[]) => void
}

/** Saved-session list backed by a global signal so other components
 *  (TabsBar in particular — pinned ghost tabs need a human title to
 *  display when their own `g.title` is empty) can read the same data
 *  without round-tripping through bridge.getSavedSessions on each
 *  render. The hook still owns load orchestration and remove
 *  operations; consumers outside this hook just read
 *  `savedSessionsSignal` / `savedSessionsByConvId`. */
export function useSavedSessions(): UseSavedSessionsResult {
  const [loaded, setLoaded] = useState(false)
  const savedSessions = savedSessionsSignal.value

  const load = useCallback(async () => {
    const bridge = window.kaminBridge
    if (!bridge?.getSavedSessions) return
    try {
      const sessions = await bridge.getSavedSessions()
      savedSessionsSignal.value = sessions.filter(s => !deleting.has(s.conversationId))
      setLoaded(true)
    } catch {
      // ignore
    }
  }, [])

  const forget = useCallback(async (bridge: KaminBridgeApi, conversationId: string) => {
    deleting.add(conversationId)
    const shownAgain = () => { deleting.delete(conversationId); return load() }
    try {
      await deleteConversation(bridge, conversationId, shownAgain)
    } finally {
      deleting.delete(conversationId)
    }
  }, [load])

  const removeSaved = useCallback((conversationId: string) => {
    const bridge = window.kaminBridge
    if (!bridge) return
    // Optimistic update — drop from the signal immediately so the UI
    // reacts before the server answers.
    savedSessionsSignal.value = savedSessionsSignal.value.filter(
      s => s.conversationId !== conversationId,
    )
    void forget(bridge, conversationId)
  }, [forget])

  const removeSavedBatch = useCallback((conversationIds: string[]) => {
    const bridge = window.kaminBridge
    if (!bridge) return
    const set = new Set(conversationIds)
    savedSessionsSignal.value = savedSessionsSignal.value.filter(
      s => !set.has(s.conversationId),
    )
    for (const id of conversationIds) void forget(bridge, id)
  }, [forget])

  useEffect(() => { load() }, [load])

  // The host announces every change of the list: a new chat is in it before
  // its tab closes, and a rename or a removal shows on every page.
  useEffect(() => {
    const bridge = window.kaminBridge
    const off = bridge?.onSavedSessionsChanged?.(() => { void load() })
    return () => { if (typeof off === 'function') off() }
  }, [load])

  return { savedSessions, loaded, reload: load, removeSaved, removeSavedBatch }
}
