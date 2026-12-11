import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import styles from './PluginHookApprovalModal.module.css'
import { showToast } from '../../../signals/toasts'
import {
  approvalSelectionKey,
  eventHint,
  formatHookDeclaration,
  formatReviewText,
  handlerSummary,
  handlerTimeout,
  initiallySelectedHookHashes,
  isReviewableHandler,
  looksDangerous,
  type ApprovalHandler,
} from './hook-approval-display'

interface PendingApproval {
  pluginId: string
  hooks: Array<{ event: string; matcher?: string; handler: ApprovalHandler; hash: string }>
  approvedHashes?: string[]
}

interface SelectionState {
  approvalKey: string
  hashes: Set<string>
}

const EMPTY_SELECTION = new Set<string>()

/** The webview↔host invoke transport answers by frame id and has no deadline
 *  of its own, so a dropped reply leaves the promise pending forever. Observed
 *  on the Windows approval gate: the host logged `{ok:true}` for
 *  `hooks:set-plugin-approval` while this modal stayed on `Saving…` — and it
 *  is a full-screen overlay, so the wedge also locks the chat behind it. Bound
 *  the wait, surface it, and let the user retry (the write is idempotent). */
const SAVE_TIMEOUT_MS = 15_000

function withSaveTimeout<T>(pending: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Bridge did not answer in 15s. Approvals may not be saved — try again.')),
      SAVE_TIMEOUT_MS,
    )
    void pending.then(resolve, reject).finally(() => { clearTimeout(timer) })
  })
}

function showRestartNotice(pluginId: string): void {
  showToast({
    type: 'info',
    title: `${pluginId}: restart required`,
    message: 'Hook approvals are synced. Close and reopen existing chats to apply the new hook set.',
    duration: 12_000,
  })
}

/** Modal that pops when a freshly installed plugin declares hooks. User
 *  must explicitly approve each (or all) before they can fire. Approved
 *  set is stored as sha256 hashes per plugin — re-install of the same
 *  manifest auto-approves; any change re-prompts. */
export function PluginHookApprovalModal(): JSX.Element | null {
  const bridge = useBridge()
  const [queue, setQueue] = useState<PendingApproval[]>([])
  const pending = queue[0] ?? null
  const [selection, setSelection] = useState<SelectionState>({ approvalKey: '', hashes: new Set() })
  const [saving, setSaving] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const dialogRef = useRef<HTMLDivElement>(null)
  const hasPending = pending !== null
  const pendingApprovalKey = pending
    ? approvalSelectionKey(pending.pluginId, pending.hooks, pending.approvedHashes ?? [])
    : ''
  const selected = selection.approvalKey === pendingApprovalKey ? selection.hashes : EMPTY_SELECTION

  useEffect(() => {
    const enqueue = (data: PendingApproval) => {
      setQueue(current => [...current.filter(item => item.pluginId !== data.pluginId), data])
    }
    const off = bridge.onPluginHooksAwaitingApproval(enqueue)
    void bridge.hooksListPendingPluginApprovals().then((items) => {
      setQueue(current => {
        const refreshed = new Set(items.map(item => item.pluginId))
        return [...current.filter(item => !refreshed.has(item.pluginId)), ...items]
      })
    }).catch(() => { /* keep runtime event fallback */ })
    return () => { try { off?.() } catch { /* ignore */ } }
  }, [])

  useEffect(() => {
    if (!pending) return
    // A quiet heuristic is not proof of safety. Only an already reviewed,
    // byte-identical declaration may start selected.
    setSelection({
      approvalKey: pendingApprovalKey,
      hashes: initiallySelectedHookHashes(pending.hooks, pending.approvedHashes ?? []),
    })
  }, [pendingApprovalKey])

  useLayoutEffect(() => {
    if (!hasPending) return
    // One focus session spans the entire queue. Switching its head must not
    // restore/re-capture a button in the preceding dialog as the return target.
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const keepFocusInDialog = () => {
      const dialog = dialogRef.current
      if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
    }
    // Startup composer autofocus can run after this dialog opens. Keep the
    // aria-modal focus boundary intact for programmatic focus as well as Tab.
    document.addEventListener('focusin', keepFocusInDialog)
    return () => {
      document.removeEventListener('focusin', keepFocusInDialog)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [hasPending])

  useLayoutEffect(() => {
    if (pendingApprovalKey) dialogRef.current?.focus()
  }, [pendingApprovalKey])

  if (!pending) return null

  async function save(hashes: string[], failure: string): Promise<void> {
    if (!pending) return
    const pluginId = pending.pluginId
    setSaving(true)
    try {
      const result = await withSaveTimeout(bridge.hooksSetPluginApproval(pluginId, hashes))
      if (!result?.ok) throw new Error(result?.error || failure)
      if (result.restartRequired) showRestartNotice(pluginId)
      setQueue(current => current.slice(1))
      setSaving(false)
    } catch (err) {
      // Hand the dialog back first: the recovery read below travels the same
      // transport and must not extend `Saving…` by a second timeout.
      setSaving(false)
      showToast({ type: 'error', title: pluginId, message: err instanceof Error ? err.message : String(err) })
      // The host may have written the store even though we never saw the reply.
      // Re-read the pending set so a save that did land still closes the modal
      // instead of asking the user to redo a decision the bridge already has.
      try {
        setQueue(await withSaveTimeout(bridge.hooksListPendingPluginApprovals()))
      } catch { /* keep the queue as-is — the toast already asked for a retry */ }
    }
  }

  const approveSelected = (): Promise<void> => save(Array.from(selected), 'Approval could not be saved')
  const rejectAll = (): Promise<void> => save([], 'Rejection could not be saved')

  function handleDialogKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !dialogRef.current) return
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
      'input:not([disabled]),button:not([disabled]),[href],[tabindex]:not([tabindex="-1"])',
    )).filter(element => element.offsetParent !== null)
    if (focusable.length === 0) {
      event.preventDefault()
      dialogRef.current.focus()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (active === dialogRef.current || !dialogRef.current.contains(active)) {
      event.preventDefault()
      if (event.shiftKey) last.focus(); else first.focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  async function copyDeclaration(handler: ApprovalHandler): Promise<void> {
    try {
      await navigator.clipboard.writeText(formatHookDeclaration(handler))
      showToast({ type: 'success', title: pending.pluginId, message: 'Hook declaration copied' })
    } catch (err) {
      showToast({ type: 'error', title: pending.pluginId, message: err instanceof Error ? err.message : String(err) })
    }
  }

  const count = pending.hooks.length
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

  const secondaryButton = 'padding:6px 14px;background:transparent;border:1px solid var(--tint-surface-medium);color:var(--text-primary);border-radius:var(--radius-md);cursor:pointer;font-size:var(--fs-sm);font-weight:500'

  return (
    <div style="
      position:fixed;inset:0;background:var(--overlay-deep);
      display:flex;align-items:center;justify-content:center;
      z-index:var(--z-modal);padding:var(--hook-approval-overlay-pad);box-sizing:border-box;
      --hook-approval-overlay-pad:clamp(var(--space-2),3vw,var(--space-4));
      --hook-approval-pad:clamp(var(--space-3),4vw,var(--space-5));
    ">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugin-hook-approval-title"
        aria-describedby="plugin-hook-approval-description"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        style="
          background:var(--bg-mantle);border-radius:var(--radius-lg);outline:none;
          width:min(640px,100%);max-height:calc(100vh - 2 * var(--hook-approval-overlay-pad));
          display:flex;flex-direction:column;box-shadow:var(--shadow-modal);box-sizing:border-box;
        "
      >
        <div style="padding:var(--hook-approval-pad) var(--hook-approval-pad) var(--space-3)">
          <h2 id="plugin-hook-approval-title" style="margin:0 0 6px;font-size:var(--fs-lg);font-weight:600;color:var(--text-primary);overflow-wrap:anywhere">
            Allow hooks from {pending.pluginId}?
          </h2>
          <p id="plugin-hook-approval-description" style="margin:0;color:var(--text-secondary);font-size:var(--fs-sm);line-height:var(--lh-base)">
            This plugin wants to run {count === 1 ? 'a command' : `${count} commands`} automatically
            during your chats. Allow only what you trust; nothing runs until you allow it.
          </p>
        </div>

        <div style="flex:1;min-height:0;overflow-y:auto;padding:0 var(--hook-approval-pad)">
          {pending.hooks.map((h, index) => {
            const danger = looksDangerous(h.handler)
            const reviewable = isReviewableHandler(h.handler)
            const matcher = h.matcher ? formatReviewText(h.matcher) : ''
            const hint = eventHint(h.event)
            const timeout = handlerTimeout(h.handler)
            const summary = handlerSummary(h.handler)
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
                    type="checkbox"
                    checked={selected.has(h.hash)}
                    disabled={saving || !reviewable}
                    onChange={(e: any) => { toggle(h.hash, e.target.checked) }}
                    style="grid-column:1;grid-row:1;margin:3px 0 0;width:15px;height:15px;cursor:pointer;accent-color:var(--accent-action)"
                  />
                  <label
                    for={checkboxId}
                    data-hook-name
                    style="grid-column:2;grid-row:1;min-width:0;cursor:pointer;font-size:var(--fs-sm);font-weight:600;color:var(--text-primary);overflow-wrap:anywhere;line-height:var(--lh-base)"
                  >
                    {h.event}
                  </label>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => { toggleDetails(h.hash) }}
                    style="grid-column:3;grid-row:1;padding:2px 6px;background:transparent;border:none;color:var(--text-muted);cursor:pointer;font-size:var(--fs-xs);border-radius:var(--radius-sm);white-space:nowrap"
                  >
                    {open ? 'Hide' : 'Details'}
                  </button>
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
                    <div
                      title={summary}
                      style="margin-top:2px;font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"
                    >
                      {summary}
                    </div>
                  </label>
                </div>
                {open && (
                  <div style="margin:var(--space-2) 0 0 calc(15px + var(--space-3));position:relative">
                    <pre style="
                      margin:0;font-size:var(--fs-xs);color:var(--text-primary);
                      font-family:var(--font-mono);white-space:pre-wrap;word-break:break-word;
                      background:var(--bg-base);padding:var(--space-2) var(--space-3);border-radius:var(--radius-md);
                      max-height:220px;overflow:auto;user-select:text;
                    ">
                      {formatHookDeclaration(h.handler)}
                    </pre>
                    <button
                      type="button"
                      onClick={() => { void copyDeclaration(h.handler) }}
                      disabled={saving}
                      style="position:absolute;top:6px;right:6px;padding:2px 8px;background:var(--bg-surface);border:none;color:var(--text-secondary);border-radius:var(--radius-sm);cursor:pointer;font-size:var(--fs-xxs)"
                    >
                      Copy
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div style="display:flex;gap:var(--space-2);align-items:center;padding:var(--space-3) var(--hook-approval-pad) var(--space-4);border-top:1px solid var(--tint-surface-soft);flex-wrap:wrap">
          <button
            type="button"
            onClick={() => setSelection({
              approvalKey: pendingApprovalKey,
              hashes: allSelected ? new Set() : new Set(reviewableHashes),
            })}
            disabled={saving || reviewableHashes.length === 0}
            style="margin-right:auto;padding:6px 4px;background:transparent;border:none;color:var(--accent-action);cursor:pointer;font-size:var(--fs-sm);white-space:nowrap"
          >
            {allSelected ? 'Clear selection' : 'Select all'}
          </button>
          <div data-hook-actions class={styles.actions} style="display:flex;gap:var(--space-2);flex:1 1 auto;justify-content:flex-end;flex-wrap:wrap">
          <button type="button" onClick={rejectAll} disabled={saving} style={`${secondaryButton};white-space:nowrap`}>
            Reject all
          </button>
          <button
            type="button"
            onClick={approveSelected}
            disabled={saving || selected.size === 0}
            style={`padding:6px 14px;border:none;border-radius:var(--radius-md);font-size:var(--fs-sm);font-weight:600;white-space:nowrap;${
              selected.size === 0
                ? 'background:var(--bg-surface);color:var(--text-disabled);cursor:default'
                : 'background:var(--accent-action);color:var(--accent-action-fg);cursor:pointer'
            }`}
          >
            {saving ? 'Saving…' : selected.size === count ? `Allow ${count === 1 ? 'hook' : `all ${count}`}` : `Allow ${selected.size} of ${count}`}
          </button>
          </div>
        </div>
      </div>
    </div>
  )
}
