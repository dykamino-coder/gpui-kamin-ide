import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { tellDialog, useProgramQuestion } from '../../../lib/program-question'
import { type PendingApproval, hookSet, versionOf, hookOwner, useHookApprovalQueue, waitingHooks } from './hook-approval-queue'
import { useBridge } from '../../../hooks/useBridge'
import { tellUploaded } from './review-notices'
import { SaveTimeout, withSaveTimeout } from './save-timeout'
import { showToast } from '../../../signals/toasts'
import { errorText, ownErrors } from '../../../lib/own-errors'

/** The same review and recovery policy in a chat and in the program's dialog.
 * A page given an initial review owns only that question. Keep it alive until
 * the response has been committed, even if the broadcast reaches us first. */
export function useHookReview(requestedOnly: boolean, initial?: PendingApproval) {
  const bridge = useBridge()
  const { queue, setQueue, reread, known, decideLater } = useHookApprovalQueue(requestedOnly, initial)
  const submitting = useRef(new Set<string>())
  const [savingId, setSavingId] = useState<string | null>(null)
  const [verify, setVerify] = useState(false)
  const [checking, setChecking] = useState(false)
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

  // The first recovery read may race the write. After a timeout a second
  // press can only read the decision, never submit the same command again.
  async function checkStatus(automatic = false): Promise<void> {
    if (!initial || checking) return
    setChecking(true)
    try {
      const [current] = await withSaveTimeout(ownErrors(bridge).hooksListPendingPluginApprovals(initial.pluginId))
      if (!current || hookSet(current) !== revision) setQueue([])
      else if (!automatic) setVerify(false)
    } catch (error) {
      setVerify(true)
      if (!automatic) showToast({ type: 'error', title: hookOwner(initial.pluginId).name, message: errorText(error) })
    } finally { setChecking(false) }
  }

  async function save(hashes: string[], failure: string): Promise<void> {
    if (!pending || submitting.current.has(pending.pluginId) || saving || verify || checking) return
    const { pluginId } = pending
    submitting.current.add(pluginId)
    const saved = () => {
      submitting.current.delete(pluginId)
      setSavingId(id => (id === pluginId ? null : id))
    }
    setSavingId(pluginId)
    try {
      const answer = ownErrors(bridge).hooksSetPluginApproval(pluginId, hashes, { ...versionOf(pending), ...(initial && { program: true }) })
      // Keep listening to the original reply even after the UI stops waiting.
      await withSaveTimeout(answer.then(result => {
        if (!result?.ok) throw new Error(result?.error || failure)
        if (!initial) void tellUploaded(ownErrors(bridge).hooksPluginApprovalUpload(pluginId), hookOwner(pluginId).name, hashes.length)
        setQueue(current => current.filter(item => item.pluginId !== pluginId || hookSet(item) !== revision))
      }))
      saved()
    } catch (err) {
      saved()
      showToast({ type: 'error', title: hookOwner(pluginId).name, message: errorText(err) })
      if (initial) {
        setVerify(err instanceof SaveTimeout)
        return checkStatus(true)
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


  return { pending, known: !remote && (!!initial || known), saving, save, notNow, checking, verify, checkStatus }
}
