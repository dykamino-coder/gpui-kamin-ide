// The `kaminide` virtual module (Phase 3) — what `require('kaminide')` resolves
// to inside an extension. ADDITIVE to `vscode`: an extension that never requires
// it is unaffected, and it is NOT exposed as `vscode.kaminide` (which would
// violate the faithful `@types/vscode` mirror). Sessions are global and shared;
// `window` is per extension, because the toasts it owns belong to that
// extension alone (one extension cannot close another's notices).
import type { SessionsApi } from "./api/sessions.js"
import type { Modal, ModalOptions } from "./api/webview-modal.js"
import { exitReason, type ExitReason } from "./exit-reason.js"

/** `kaminide.version` — the API contract version, bumped when the surface in
 *  kaminide.d.ts changes (minor = additive; extensions feature-detect on it). */
const KAMINIDE_API_VERSION = "2.7.0"

/** Lifetime of a `shell.showMessage` toast. VS Code keeps every notification
 *  with buttons until the user decides, and `vscode.window.show*Message` keeps
 *  that meaning: approvals and elicitations MUST wait. `transientMs` is the
 *  explicit opt-out for notices whose buttons are a shortcut, not a decision
 *  (BR-23: "Session finished — Open"). On timeout the request settles
 *  `undefined`, like a dismiss. `owner` bounds the lifetime from the other
 *  side: closing the owner (`shell.closeMessages`) removes the toast and
 *  settles its request `undefined`. */
export interface WorkspaceTarget { path: string; action: string }

export interface ShowMessageOptions {
  workspaceEdit?: { extension: string; files: WorkspaceTarget[] }
  transientMs?: number
  owner?: string
}

export type ShowMessageHook = (
  severity: "info" | "warning" | "error",
  message: string,
  items: string[],
  options?: ShowMessageOptions,
) => Promise<string | undefined>

/** Close every toast whose owner is `owner` or a path nested under it. */
export type CloseMessagesHook = (owner: string) => void

export interface TransientMessageOptions {
  severity?: "info" | "warning" | "error"
  /** Countdown before the toast closes itself; the shell bounds it. */
  durationMs?: number
}

export interface OwnedMessageOptions extends TransientMessageOptions {
  /** A path such as `tab/<id>/resume`. The notice lives no longer than its
   *  owner: `closeMessages("tab/<id>")` closes it with every other notice of
   *  that tab. Without `durationMs` a notice with buttons waits for the user. */
  owner: string
}

export interface KaminideWindowApi {
  showTransientMessage(message: string, options?: TransientMessageOptions, ...items: string[]): Promise<string | undefined>
  showOwnedMessage(message: string, options: OwnedMessageOptions, ...items: string[]): Promise<string | undefined>
  closeMessages(owner: string): void
  readClipboardFiles(): Promise<string[]>
  createModal(viewType: string, title: string, options?: ModalOptions): Modal
}

export type CreateModalHook = (viewType: string, title: string, options: ModalOptions) => Modal

export interface KaminideApi {
  readonly version: string
  readonly sessions: SessionsApi
  readonly window: KaminideWindowApi
  exitReason(): ExitReason | undefined
}

/** Default countdown of a transient notice; equals the shell's TOAST_MS. */
export const TRANSIENT_DEFAULT_MS = 8000

/** The shell's bound on an owner path (`host::show_message::OWNER_MAX_LEN`). */
const OWNER_MAX_LEN = 256

function durationOf(options: TransientMessageOptions | undefined): number | undefined {
  const ms = options?.durationMs
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms)) : undefined
}

/** The extension's owner path as the shell sees it: namespaced by the
 *  extension id, segments non-empty. `null` = not a usable owner. */
export function shellOwner(extensionId: string, owner: unknown): string | null {
  if (typeof owner !== "string" || !owner) return null
  const path = `${extensionId}/${owner}`
  if (path.length > OWNER_MAX_LEN || path.split("/").some((seg) => !seg)) return null
  return path
}

export function createKaminideApi(
  sessions: SessionsApi,
  showMessage: ShowMessageHook,
  closeMessages: CloseMessagesHook,
  extensionId: string,
  readClipboardFiles: () => Promise<string[]>,
  createModal: CreateModalHook,
): KaminideApi {
  const titlesOf = (items: unknown[]): string[] => items.filter((it): it is string => typeof it === "string")
  const window: KaminideWindowApi = {
    showTransientMessage: (message, options, ...items) =>
      showMessage(options?.severity ?? "info", message, titlesOf(items), { transientMs: durationOf(options) ?? TRANSIENT_DEFAULT_MS }),
    showOwnedMessage: (message, options, ...items) => {
      // Extensions are untyped callers: a missing options object is refused here.
      const owner = shellOwner(extensionId, (options as OwnedMessageOptions | undefined)?.owner)
      if (!owner) return Promise.reject(new Error("showOwnedMessage: owner must be a non-empty path"))
      const transientMs = durationOf(options)
      return showMessage(options.severity ?? "info", message, titlesOf(items), transientMs ? { transientMs, owner } : { owner })
    },
    closeMessages: (owner) => {
      const path = shellOwner(extensionId, owner)
      if (path) closeMessages(path)
    },
    readClipboardFiles,
    createModal: (viewType, title, options) => createModal(viewType, title, options ?? {}),
  }
  return { version: KAMINIDE_API_VERSION, sessions, window, exitReason }
}
