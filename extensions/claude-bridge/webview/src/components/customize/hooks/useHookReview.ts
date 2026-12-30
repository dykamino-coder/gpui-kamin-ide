import { useEffect, useState } from 'preact/hooks'
import { tellDialog, useProgramQuestion } from '../../../lib/program-question'
import { type PendingApproval, hookOwner, useHookApprovalQueue, waitingHooks } from './hook-approval-queue'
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
  const pending = queue[0] ?? (savingId && initial ? initial : null)
  const saving = pending !== null && savingId === pending.pluginId
  const remote = useProgramQuestion(pending ? { kind: 'hooks', id: pending.pluginId, requested: requestedOnly } : null,
    known, reply => {
      if (!pending) return
      if (reply.questionEnd === 'dismissed') void decideLater(pending)
      else setQueue(current => current.filter(item => item.pluginId !== pending.pluginId))
    })
  useEffect(() => {
    if (!initial) return
    if (pending && !savingId) tellDialog('ready')
    else if (!savingId) tellDialog('done')
  }, [!!pending, savingId])
  useEffect(() => { if (initial) tellDialog('saving', { busy: !!savingId }) }, [!!savingId])
  async function save(hashes: string[], failure: string): Promise<void> {
    if (!pending) return
    const { pluginId, hooks, approvedHashes = [] } = pending
    const saved = () => setSavingId(id => (id === pluginId ? null : id))
    setSavingId(pluginId)
    try {
      const result = await withSaveTimeout(ownErrors(bridge).hooksSetPluginApproval(pluginId, hashes, { hooks: hooks.map(h => h.hash), approved: approvedHashes }))
      if (!result?.ok) throw new Error(result?.error || failure)
      void tellUploaded(ownErrors(bridge).hooksPluginApprovalUpload(pluginId), hookOwner(pending.pluginId).name, hashes.length)
      setQueue(current => current.filter(item => item.pluginId !== pluginId))
      saved()
    } catch (err) {
      saved() // not after the recovery read below: it may take a second timeout
      showToast({ type: 'error', title: hookOwner(pending.pluginId).name, message: errorText(err) })
      // The host may have written the store even though we never saw the reply.
      // Re-read the pending set so a save that did land still closes the modal
      // instead of asking the user to redo a decision the bridge already has.
      try {
        await withSaveTimeout(reread())
      } catch { /* keep the queue as-is — the toast already asked for a retry */ }
    }
  }

  function notNow(): void {
    if (!pending || saving) return
    if (initial) {
      setSavingId(pending.pluginId)
      void decideLater(pending).finally(() => setSavingId(null))
    } else void decideLater(pending)
    if (requestedOnly || waitingHooks(pending).length === 0) return
    showToast({ type: 'info', title: hookOwner(pending.pluginId).name, message: 'Its hooks do not run until you allow them. You will be asked again at the next start.' })
  }


  return { pending, known: !remote && (!!initial || known), saving, save, notNow }
}
