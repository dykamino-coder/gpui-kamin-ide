import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import { tellDialog, useProgramQuestion } from '../../../lib/program-question'
import { type PendingApproval, hookSet, versionOf, hookOwner, useHookApprovalQueue, waitingHooks } from './hook-approval-queue'
import { useBridge } from '../../../hooks/useBridge'
import { tellUploaded } from './review-notices'
import { withSaveTimeout } from './save-timeout'
import { showToast } from '../../../signals/toasts'
import { errorText, ownErrors } from '../../../lib/own-errors'

/** The same review and recovery policy in a chat and in the program's dialog.
 * A page given an initial review owns only that question. Keep it alive until
 * the response has been committed, even if the broadcast reaches us first. */
export function useHookReview(requestedOnly: boolean, initial?: PendingApproval) {
  const bridge = useBridge()
  const { queue, setQueue, reread, known, decideLater } = useHookApprovalQueue(requestedOnly, initial)
  const [savingId, setSavingId] = useState<string | null>(null)
  // Keep the last review visible while its decision is being acknowledged.
  const head = queue[0] ?? (savingId && initial ? initial : null)
  const pending = head && { ...head, hooks: [...new Map(head.hooks.map(row => [row.hash, row])).values()] }
  const saving = pending !== null && savingId === pending.pluginId
  const revision = pending ? hookSet(pending) : undefined
  const remote = useProgramQuestion(pending ? { kind: 'hooks', id: pending.pluginId, requested: requestedOnly } : null,
    known, reply => {
      if (!pending) return
      // A later event may already have replaced this version in the chat.
      setQueue(current => current.filter(item => item.pluginId !== pending.pluginId ||
        hookSet(item) !== (reply.revision ?? revision)))
      void reread().catch(() => {})
    }, revision)
  useLayoutEffect(() => {
    if (initial) tellDialog('review', { review: versionOf(initial) })
  }, [initial])
  useEffect(() => {
    if (initial && !pending && !savingId) tellDialog('done')
  }, [!!pending, savingId])
  useEffect(() => { if (initial) tellDialog('saving', { busy: !!savingId }) }, [!!savingId])
  async function save(hashes: string[], failure: string): Promise<void> {
    if (!pending) return
    const { pluginId } = pending
    const saved = () => setSavingId(id => (id === pluginId ? null : id))
    setSavingId(pluginId)
    try {
      const result = await withSaveTimeout(ownErrors(bridge).hooksSetPluginApproval(pluginId, hashes, { ...versionOf(pending), ...(initial && { program: true }) }))
      if (!result?.ok) throw new Error(result?.error || failure)
      if (!initial) void tellUploaded(ownErrors(bridge).hooksPluginApprovalUpload(pluginId), hookOwner(pending.pluginId).name, hashes.length)
      setQueue(current => current.filter(item => item.pluginId !== pluginId || hookSet(item) !== revision))
      saved()
    } catch (err) {
      saved() // not after the recovery read below: it may take a second timeout
      showToast({ type: 'error', title: hookOwner(pending.pluginId).name, message: errorText(err) })
      // The host may have written the store even though we never saw the reply.
      // Re-read the pending set so a save that did land still closes the modal
      // instead of asking the user to redo a decision the bridge already has.
      if (initial) {
        // A changed declaration needs a fresh page, never reuse the old checks.
        const current = await withSaveTimeout(bridge.hooksListPendingPluginApprovals(pluginId)).catch(() => null)
        if (current && (!current[0] || hookSet(current[0]) !== revision)) tellDialog('done')
        return
      }
      try {
        await withSaveTimeout(reread())
      } catch { /* keep the queue as-is — the toast already asked for a retry */ }
    }
  }

  function notNow(): void {
    if (!pending || saving) return
    if (initial) return tellDialog('later')
    void decideLater(pending)
    if (requestedOnly || waitingHooks(pending).length === 0) return
    showToast({ type: 'info', title: hookOwner(pending.pluginId).name, message: 'Its hooks do not run until you allow them. You will be asked again at the next start.' })
  }


  return { pending, known: !remote && (!!initial || known), saving, save, notNow }
}
