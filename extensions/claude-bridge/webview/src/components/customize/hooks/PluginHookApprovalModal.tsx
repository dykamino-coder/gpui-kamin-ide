import { type PendingApproval, hookOwner } from './hook-approval-queue'
import { useHookReview } from './useHookReview'
import modal from '@kamin/bridge-ui/Modal.module.css'
import field from '@kamin/bridge-ui/Field.module.css'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { CopyDeclaration } from './CopyDeclaration'
import { HookSummaryLine } from './HookSummaryLine'
import styles from './PluginHookApprovalModal.module.css'
import { useDialogFocus } from '../../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../../lib/escape-router'
import {
  approvalSelectionKey, eventHint, formatHookDeclaration, formatReviewText,
  handlerTimeout, initiallySelectedHookHashes, isReviewableHandler, looksDangerous,
} from './hook-approval-display'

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
  const { pending, known, saving, save, notNow } = useHookReview(requestedOnly, initial)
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
  useDialogFocus(open, dialogRef)
  // A saving program dialog leaves Escape to the native recovery action.
  useEscapeLayer(open && !(initial && saving), escapePriority.dialog, notNow, () => dialogRef.current)

  useLayoutEffect(() => {
    if (pendingApprovalKey) dialogRef.current?.focus()
  }, [pendingApprovalKey, open])

  if (!open) return null

  const approveSelected = (): Promise<void> => save(Array.from(selected), 'Approval could not be saved')
  const rejectAll = (): Promise<void> => save([], 'Rejection could not be saved')

  const count = pending.hooks.length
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
        aria-describedby="plugin-hook-approval-description"
        tabIndex={-1}
        class={[modal.modal, styles.review].join(' ')}
      >
        <div class={modal.header} style="display:block">
          <h2 id="plugin-hook-approval-title" class={modal.title} style="margin-bottom:var(--space-2)">
            Allow hooks from {owner.project ? 'the project ' : ''}{owner.name}?
          </h2>
          <p id="plugin-hook-approval-description" style="margin:0;color:var(--text-secondary);font-size:var(--fs-sm);line-height:var(--lh-base)">
            {owner.project
              ? <>The settings in <code>{owner.folder}</code> want</>
              : 'This plugin wants'} to run {count === 1 ? 'a command' : `${count} commands`} automatically
            during your chats. Allow only what you trust; nothing runs until you allow it.
            {owner.project && ' If the project changes a command, you are asked again.'}
          </p>
        </div>

        <div class={[modal.body, styles.list].join(' ')}>
          {pending.hooks.map((h, index) => {
            const danger = looksDangerous(h.handler)
            const reviewable = isReviewableHandler(h.handler)
            const matcher = h.matcher ? formatReviewText(h.matcher) : ''
            const hint = eventHint(h.event)
            const timeout = handlerTimeout(h.handler)
            const open = expanded.has(h.hash)
            const checkboxId = `plugin-hook-${h.hash}`
            return (
              <div
                key={h.hash}
                style={`padding:var(--space-3) 0;${index > 0 ? 'border-top:1px solid var(--tint-surface-soft);' : ''}min-width:0`}
              >
                {/* Grid, not a flex row: the event name and Details share the
                    first line, and everything else spans the full width under
                    the name, so a narrow chat panel neither overlaps the name
                    with Details nor wraps the description one word per line. */}
                <div
                  data-hook-row
                  style="display:grid;grid-template-columns:15px minmax(0,1fr) auto;column-gap:var(--space-3);row-gap:2px;align-items:start;min-width:0"
                >
                  <input
                    id={checkboxId}
                    type="checkbox" class={field.checkbox}
                    checked={selected.has(h.hash)}
                    disabled={saving || !reviewable}
                    onChange={(e) => { toggle(h.hash, e.currentTarget.checked) }}
                    style="grid-column:1;grid-row:1;margin-top:3px"
                  />
                  <label
                    for={checkboxId}
                    data-hook-name
                    style="grid-column:2;grid-row:1;min-width:0;cursor:pointer;font-size:var(--fs-sm);font-weight:600;color:var(--text-primary);overflow-wrap:anywhere;line-height:var(--lh-base)"
                  >
                    {h.event}
                  </label>
                  <Button variant="ghost" size="compact"
                    aria-expanded={open}
                    onClick={() => { toggleDetails(h.hash) }}
                    style="grid-column:3;grid-row:1"
                  >
                    {open ? 'Hide' : 'Details'}
                  </Button>
                  <label
                    for={checkboxId}
                    data-hook-body
                    style="grid-column:2 / -1;grid-row:2;min-width:0;cursor:pointer"
                  >
                    {(hint || matcher || timeout || danger || !reviewable) && (
                      <div style="display:flex;gap:2px var(--space-2);align-items:baseline;flex-wrap:wrap;min-width:0">
                        {(hint || matcher) && (
                          <span style="font-size:var(--fs-xs);color:var(--text-muted);overflow-wrap:anywhere">
                            {hint}{matcher ? `${hint ? ', ' : ''}for ${matcher}` : ''}
                          </span>
                        )}
                        {timeout && <span style="font-size:var(--fs-xs);color:var(--text-muted);white-space:nowrap">· up to {timeout}s</span>}
                        {danger && (
                          <span style="font-size:var(--fs-xxs);padding:1px 6px;border-radius:var(--radius-xs);background:var(--tint-red-soft);color:var(--accent-red);font-weight:600;white-space:nowrap">
                            Dangerous command
                          </span>
                        )}
                        {!reviewable && (
                          <span style="font-size:var(--fs-xxs);padding:1px 6px;border-radius:var(--radius-xs);background:var(--tint-red-soft);color:var(--accent-red);font-weight:600;white-space:nowrap">
                            Invalid — can’t be allowed
                          </span>
                        )}
                      </div>
                    )}
                    <HookSummaryLine handler={h.handler} event={h.event} />
                  </label>
                </div>
                {open && (
                  <div style="margin:var(--space-2) 0 0 calc(15px + var(--space-3));position:relative">
                    <pre style="
                      margin:0;font-size:var(--fs-xs);color:var(--text-primary);
                      font-family:var(--font-mono);white-space:pre-wrap;word-break:break-word;
                      background:var(--bg-raised);padding:var(--space-2) var(--space-3);border-radius:var(--radius-md);
                      max-height:220px;overflow:auto;user-select:text;
                    ">
                      {formatHookDeclaration(h.handler)}
                    </pre>
                    <CopyDeclaration disabled={saving} pluginId={pending.pluginId} handler={h.handler} />
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div class={modal.footer}>
          <Button variant="ghost" size="compact"
            onClick={() => setSelection({
              approvalKey: pendingApprovalKey,
              hashes: allSelected ? new Set() : new Set(reviewableHashes),
            })}
            disabled={saving || reviewableHashes.length === 0}
            style="margin-right:auto"
          >
            {allSelected ? 'Clear selection' : 'Select all'}
          </Button>
          <div data-hook-actions class={styles.actions}>
            <Button variant="ghost" onClick={notNow} disabled={saving}>
              Not now
            </Button>
            <Button variant="secondary" onClick={rejectAll} disabled={saving}>
              Reject all
            </Button>
            <Button variant="primary"
              onClick={approveSelected}
              disabled={saving || selected.size === 0}
            >
              {saving ? 'Saving…' : selected.size === count ? `Allow ${count === 1 ? 'hook' : `all ${count}`}` : `Allow ${selected.size} of ${count}`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
