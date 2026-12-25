// Toast adapter — KaminIDE VSIX.
//
// The Electron app spawned separate OS-level notification windows when the
// main window was unfocused (electron/main/notifications/toast-window.ts).
// Inside KaminIDE the host owns the chrome, so the faithful equivalent is
// `vscode.window.showInformationMessage` (and the question variant routes its
// click back through the registered handler). The same `spawnToast` surface is
// preserved so the copied callers (config IPC, PushNotification tool, session
// callbacks) work unchanged.
import { invokeHumanWait } from '../../human-interaction'
import { humanWindow } from '../../human-window'
import { activateSessionForTab } from "../../session-activation"
import { closeOwnedNotices, getOwnedNoticeHost, tabConditionOwner } from "./owned-notices"
import { attentionFor } from "@kamin/bridge-contracts/attention"

export type ToastKind = "question" | "finished"

export interface ToastOpts {
  kind: ToastKind
  tabId: string
  title: string
  message: string
  requestId?: string
  sticky?: boolean
}

type RouteHandler = (payload: { tabId: string; requestId?: string }) => void
let routeHandler: RouteHandler | null = null

export function setToastRouteHandler(handler: RouteHandler): void {
  routeHandler = handler
}

let notificationsEnabled: () => boolean = () => true

/** Browser preference. Native KaminIDE applies its own focus-aware policy.
 * @lintignore Configured by workspace/src/runtime.ts outside this package.
 */
export function configureToastGate(opts: { notificationsEnabled: () => boolean } | null): void {
  notificationsEnabled = opts?.notificationsEnabled ?? (() => true)
}

export type NoticeSeverity = "info" | "warning" | "error"

/** `kaminide.window.showTransientMessage` when the host has it (API 2.1.0+).
 *  A `vscode.window.show*Message` with buttons waits for the user, as in VS
 *  Code, and must keep doing so for questions and approvals. "Session
 *  finished" is a notice whose Open is a shortcut, so it needs the explicit
 *  self-closing contract instead (BR-23). Hosts without it keep the old path. */
export type TransientNotice = (
  message: string,
  options: { severity?: NoticeSeverity; durationMs?: number },
  ...items: string[]
) => Promise<string | undefined>

let transientNotice: TransientNotice | null = null

export function configureTransientNotice(fn: TransientNotice | null): void {
  transientNotice = fn
}

/** Countdown of the completion toast; equals the shell's default toast life. */
export const FINISHED_TOAST_MS = 8000

function showPlain(severity: NoticeSeverity, text: string, ...items: string[]): Thenable<string | undefined> {
  if (severity === "error") return humanWindow.showErrorMessage(text, ...items)
  if (severity === "warning") return humanWindow.showWarningMessage(text, ...items)
  return humanWindow.showInformationMessage(text, ...items)
}

/** A notice without buttons that keeps the caller's own duration. The shared
 *  API has no duration, so without the transient hook it falls back to the
 *  shell default instead of losing the notice. */
export function showTimedNotice(severity: NoticeSeverity, text: string, durationMs?: number): void {
  if (transientNotice && typeof durationMs === "number" && durationMs > 0) {
    void transientNotice(text, { severity, durationMs })
    return
  }
  void showPlain(severity, text)
}

// ─── Owned notices (see owned-notices.ts) ───────────────────────────────────

export { closeOwnedNotices, configureOwnedNotices, tabConditionOwner, tabNoticeOwner } from "./owned-notices"
export type { OwnedNoticeHost } from "./owned-notices"

/** A notice owned by `owner`. With buttons and no countdown it waits for the
 *  user — or for its owner to close it (settles `undefined`). Without an owned
 *  host it is a plain shared notice. */
export function showOwnedNotice(
  owner: string,
  severity: NoticeSeverity,
  text: string,
  items: string[] = [],
  durationMs?: number,
): Promise<string | undefined> {
  const host = getOwnedNoticeHost()
  if (!host) return Promise.resolve(showPlain(severity, text, ...items))
  const waits = items.length > 0 && !durationMs
  const notify = waits ? invokeHumanWait() : null
  notify?.(true)
  const options = durationMs ? { severity, owner, durationMs } : { severity, owner }
  return host.show(text, options, ...items).finally(() => notify?.(false))
}

/** Shown `spawnToast` notices by owner, for `closeToastsMatching`. */
const liveToasts = new Map<string, ToastOpts>()

function toastOwner(opts: ToastOpts): string {
  return opts.kind === "question"
    ? tabConditionOwner(opts.tabId, "question", opts.requestId ?? "")
    : tabConditionOwner(opts.tabId, "finished")
}

export function spawnToast(
  opts: ToastOpts,
  forceOpts?: { bypassFocusGate?: boolean; bypassEnabledGate?: boolean },
): boolean {
  if (!forceOpts?.bypassEnabledGate && !notificationsEnabled()) return false
  // Only what the person must know notifies them (contracts attention.ts).
  if (!attentionFor(opts.kind === "question" ? { kind: "question" } : { kind: "turn-end", status: "completed" })) return false
  const text = opts.title ? `${opts.title} — ${opts.message}` : opts.message
  const owner = toastOwner(opts)
  let shown: Thenable<string | undefined>
  if (opts.kind === "question") {
    // A question waits for the user: always the sticky shared notification.
    shown = getOwnedNoticeHost() ? showOwnedNotice(owner, "info", text, ["Open"]) : humanWindow.showInformationMessage(text, "Open")
  } else {
    // "finished" — offer an Open action that ACTIVATES the owning KaminIDE
    // session (switches to it + opens its chat), rather than just raising the
    // window with no way to jump to the session that finished. The browser
    // host has no native session hook and uses the existing chat route.
    shown = getOwnedNoticeHost()
      ? showOwnedNotice(owner, "info", text, ["Open"], FINISHED_TOAST_MS)
      : transientNotice
        ? transientNotice(text, { severity: "info", durationMs: FINISHED_TOAST_MS }, "Open")
        : humanWindow.showInformationMessage(text, "Open")
  }
  liveToasts.set(owner, opts)
  const settled = (): void => {
    if (liveToasts.get(owner) === opts) liveToasts.delete(owner)
  }
  void Promise.resolve(shown).then((picked) => {
    settled()
    if (picked !== "Open") return
    if (opts.kind === "question") routeHandler?.({ tabId: opts.tabId, requestId: opts.requestId })
    else if (!activateSessionForTab(opts.tabId)) routeHandler?.({ tabId: opts.tabId })
  }, settled)
  return true
}

/** Close the shown `spawnToast` notices that match — the question that was
 *  answered elsewhere, for instance. A host without owned notices cannot
 *  address a shown notice; there it stays until the user dismisses it. */
export function closeToastsMatching(predicate: (opts: ToastOpts) => boolean): void {
  for (const [owner, opts] of [...liveToasts]) {
    if (!predicate(opts)) continue
    liveToasts.delete(owner)
    closeOwnedNotices(owner)
  }
}
