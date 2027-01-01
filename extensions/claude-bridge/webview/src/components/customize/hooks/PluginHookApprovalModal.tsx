import { useLongWait } from '../../../lib/wait-clock'
import { type PendingApproval, hookOwner } from './hook-approval-queue'
import { useHookReview } from './useHookReview'
import modal from '@kamin/bridge-ui/Modal.module.css'
import { ChoiceInput } from '../../ui/Field'
import field from '@kamin/bridge-ui/Field.module.css'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { QuestionHeader, useQuestionSize } from '../Question'
import q from '../Question.module.css'
import { CopyDeclaration } from './CopyDeclaration'
import { hookCondition } from './hook-condition'
import { engineName } from '../../../lib/engine-icon'
import { HookSummaryLine } from './HookSummaryLine'
import styles from './PluginHookApprovalModal.module.css'
import { useDialogFocus } from '../../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../../lib/escape-router'
import {
  approvalSelectionKey, handlerTypeLabel, formatHookDeclaration, formatReviewText,
  handlerTimeout, initiallySelectedHookHashes, isReviewableHandler, looksDangerous,
} from './hook-approval-display'
import { plural } from '@kamin/bridge-contracts/number-format'

interface SelectionState {
  approvalKey: string
  hashes: Set<string>
}

const EMPTY_SELECTION = new Set<string>()

/** Modal that pops when a freshly installed plugin or an opened project declares hooks. User
 *  must explicitly approve each (or all) before they can fire. Approved
 *  set is stored as sha256 hashes per plugin — re-install of the same
 *  manifest auto-approves; any change re-prompts. Every waiting plugin is
 *  reviewed in turn (hook-approval-queue.ts); `requestedOnly` opens one only
 *  when asked by name. */
export function PluginHookApprovalModal({ requestedOnly = false, initial }: { requestedOnly?: boolean; initial?: PendingApproval } = {}): JSX.Element | null {
  const { pending, known, saving, save, notNow, checking, verify, checkStatus } = useHookReview(requestedOnly, initial)
  const showSaving = useLongWait(saving)
  const [selection, setSelection] = useState<SelectionState>({ approvalKey: '', hashes: new Set() })
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const dialogRef = useRef<HTMLDivElement>(null)
  const open = pending !== null && known // closed, with its selection kept, until a page just shown has read the queue
  const pendingApprovalKey = pending
    ? approvalSelectionKey(pending.pluginId, pending.hooks, pending.approvedHashes ?? [])
    : ''
  const selected = selection.approvalKey === pendingApprovalKey ? selection.hashes : EMPTY_SELECTION

  useEffect(() => {
    if (!pending) return
    // A quiet heuristic is not proof of safety. Only an already reviewed,
    // byte-identical declaration may start selected.
    setSelection({
      approvalKey: pendingApprovalKey,
      hashes: initiallySelectedHookHashes(pending.hooks, pending.approvedHashes ?? []),
    })
  }, [pendingApprovalKey])

  // One focus session spans the entire queue. Switching its head must not
  // restore/re-capture a button in the preceding dialog as the return target.
  useQuestionSize(dialogRef, open, expanded)
  useDialogFocus(open, dialogRef)
  // A saving program dialog leaves Escape to the native recovery action.
  useEscapeLayer(open && !(initial && saving), escapePriority.dialog, notNow, () => dialogRef.current)

  useLayoutEffect(() => {
    if (pendingApprovalKey) dialogRef.current?.focus()
  }, [pendingApprovalKey, open])

  if (!open) return null

  const approveSelected = (): Promise<void> => save(Array.from(selected), 'Approval could not be saved')
  const rejectAll = (): Promise<void> => save([], 'Rejection could not be saved')

  const commands = pending.hooks.every(h => handlerTypeLabel(h.handler) === 'command')
  const noun = commands ? 'command' : 'hook'
  const amount = (n: number) => plural(n, noun)
  const owner = hookOwner(pending.pluginId)
  const reviewableHashes = pending.hooks.filter(h => isReviewableHandler(h.handler)).map(h => h.hash)
  const allSelected = reviewableHashes.length > 0 && reviewableHashes.every(hash => selected.has(hash))

  function toggle(hash: string, on: boolean): void {
    const next = new Set(selected)
    if (on) next.add(hash); else next.delete(hash)
    setSelection({ approvalKey: pendingApprovalKey, hashes: next })
  }

  function toggleDetails(hash: string): void {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(hash)) next.delete(hash); else next.add(hash)
      return next
    })
  }

  return (
    <div class={modal.overlay} onClick={event => { if (event.target === event.currentTarget) notNow() }}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugin-hook-approval-title"
        aria-describedby="plugin-hook-approval-title-description"
        tabIndex={-1}
        class={`${modal.modal} ${q.sheet}`}
      >
        <div class={q.body}>
          <QuestionHeader id="plugin-hook-approval-title" icon="fa-shield-halved"
            title={`Allow ${noun}s from ${owner.project ? 'the project ' : ''}${owner.name}?`}>
            {owner.project
              ? <>Choose which {noun}s in <code>{owner.folder}</code> may run automatically. Changes require approval again.</>
              : <>This plugin can run {noun}s automatically during chats. Choose which to allow on this computer.</>}
          </QuestionHeader>
          <div class={styles.picker}>
            <span>{amount(pending.hooks.length)}</span>
            <Button variant="ghost" size="compact"
              onClick={() => setSelection({
                approvalKey: pendingApprovalKey,
                hashes: allSelected ? new Set() : new Set(reviewableHashes),
              })}
              disabled={saving || !reviewableHashes.length}
            >
              {allSelected ? 'Clear selection' : 'Select all'}
            </Button>
          </div>
          <div class={q.plate}>
            {pending.hooks.map(h => {
              const danger = looksDangerous(h.handler)
              const reviewable = isReviewableHandler(h.handler)
              const matcher = h.matcher ? formatReviewText(h.matcher) : ''
              const timeout = handlerTimeout(h.handler)
              const shown = expanded.has(h.hash)
              const condition = hookCondition(h.event, matcher)
              const details = shown ? 'Hide details' : 'Show details'
              return (
                <div key={h.hash} class={q.entry}>
                  <div data-hook-row class={styles.row}>
                    <label>
                      <ChoiceInput class={field.compact}
                        checked={selected.has(h.hash)} disabled={saving || !reviewable}
                        onChange={event => toggle(h.hash, event.currentTarget.checked)} />
                      <span data-hook-body>
                        <span data-hook-name class={styles.condition}>{condition}</span>
                        <HookSummaryLine handler={h.handler} event={h.event} />
                        {(h.installation || h.engines) && <span class={styles.scope}>
                          {h.engines?.length ? h.engines.map(engineName).join(', ') : 'All engines'}
                          {h.installation && ` · ${formatReviewText(h.installation)}`}
                        </span>}
                        {danger && <span class={styles.alert}>Dangerous command</span>}
                        {!reviewable && <span class={styles.alert}>Invalid — can’t be allowed</span>}
                      </span>
                    </label>
                    <Button variant="ghost" size="icon" icon={shown ? 'fa-chevron-up' : 'fa-chevron-down'}
                      aria-expanded={shown} aria-label={`${details}: ${condition}`} data-tooltip={details}
                      onClick={() => toggleDetails(h.hash)} />
                  </div>
                  {shown && (
                    <div class={styles.details}>
                      <div>{formatReviewText(h.event)}{matcher && ` · ${matcher}`}{timeout && ` · up to ${timeout}s`}</div>
                      <pre>{formatHookDeclaration(h.handler)}</pre>
                      <CopyDeclaration disabled={saving} pluginId={pending.pluginId} handler={h.handler} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        <div data-hook-actions class={`${q.footer} ${styles.actions}`}>
          <Button variant="ghost" class={q.start} onClick={rejectAll} disabled={saving || verify || checking}>Reject all</Button>
          <Button onClick={notNow} disabled={saving}>Not now</Button>
          {verify ? <Button variant="primary" disabled={checking} onClick={() => checkStatus()}>Check status</Button>
            : <Button variant="primary" onClick={approveSelected} disabled={saving || checking || !selected.size}>
                {showSaving ? 'Saving…' : selected.size ? `Allow ${amount(selected.size)}` : 'Allow selected'}
              </Button>}
        </div>
      </div>
    </div>
  )
}
