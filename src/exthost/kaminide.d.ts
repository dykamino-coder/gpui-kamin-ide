// Ambient type contract for the `kaminide` virtual module (Phase 3) — the
// extension-author-facing `.d.ts`, the way `@types/vscode` types `require('vscode')`.
// It is NOT imported by the host (the runtime shape lives in api-kaminide.ts +
// api/sessions.ts); it only gives TS extension authors `require('kaminide')`
// types. Keep it in sync with `KaminProject`/`KaminSession` in src/api/types.ts
// and the `SessionsApi` surface.
declare module "kaminide" {
  import type { Uri, Webview } from "vscode"

  /** A project = an explicitly opened folder (null folderPath = the "No folder" bucket). */
  export interface KaminProject {
    readonly id: string
    readonly folderPath: string | null
    readonly createdAt: number
  }

  /** A session = a named, persisted context belonging to a project. */
  export interface KaminSession {
    readonly id: string
    readonly name: string
    readonly projectId: string
    /** User-assignable accent colour (palette swatch). */
    readonly color?: string
    /** Shown in the top pinned-sessions bar. */
    readonly pinned?: boolean
    /** Loaded into memory (a titlebar tab). */
    readonly open?: boolean
    readonly lastOpened: number
    readonly createdAt: number
    /** Free-form data an extension (e.g. the Bridge VSIX) attaches to a session. */
    readonly metadata?: Record<string, unknown>
  }

  export interface SessionsChangeEvent {
    readonly added: readonly KaminSession[]
    readonly removed: readonly KaminSession[]
    readonly changed: readonly KaminSession[]
  }

  export interface Disposable { dispose(): void }

  /** Mirrors `vscode.Event<T>` — the returned Disposable goes into subscriptions. */
  export type Event<T> = (listener: (e: T) => unknown, thisArgs?: unknown, disposables?: Disposable[]) => Disposable

  /** Выделение в файле этой сессии. Строки с 1 включительно, text пуст у курсора. */
  export interface SessionEditorSelection {
    readonly path: string
    readonly startLine: number
    readonly endLine: number
    readonly text: string
    /** Multiple selections in file order. Positions start at 1, end is exclusive.
     * Columns and lengths count UTF-16 units. Text joins the ranges with LF. */
    readonly ranges?: readonly (readonly [line: number, column: number, endLine: number, endColumn: number, length: number])[]
  }

  export interface SessionsApi {
    /** API 2.5.0+. Снимок не зависит от фокуса, null при отсутствии файла или данных. */
    getEditorSelection?(sessionId: string): SessionEditorSelection | null
    /** API 2.5.0+. Передаёт id сессии, включая закрытие её файла. */
    readonly onDidChangeEditorSelection?: Event<string>
    /** All sessions, live. */
    readonly all: readonly KaminSession[]
    /** All projects, live. */
    readonly projects: readonly KaminProject[]
    /** The active session, or undefined. */
    readonly active: KaminSession | undefined
    getSession(id: string): KaminSession | undefined
    /** Delta of session changes since the last fire. */
    readonly onDidChangeSessions: Event<SessionsChangeEvent>
    readonly onDidChangeActiveSession: Event<KaminSession | undefined>
    /** The FULL project list after any change (snapshot, not a delta — projects
     *  are a short list, so listeners get the whole array). */
    readonly onDidChangeProjects: Event<readonly KaminProject[]>
    /** Create + activate a session (in `projectId`, else the active/No-folder
     *  project). Async — the sessions store round-trips the host (and, with
     *  crash isolation, the parent process). */
    createSession(opts?: { projectId?: string; name?: string }): Promise<KaminSession>
    setActiveSession(id: string): void
    updateSession(id: string, patch: { name?: string; pinned?: boolean; metadata?: Record<string, unknown> }): Promise<KaminSession | undefined>
    deleteSession(id: string): void
  }

  /** `kaminide.window` (API 2.1.0+). `showTransientMessage` shows a notice whose
   *  buttons are a shortcut, not a decision: it counts down and closes itself
   *  (settling `undefined`), unlike `vscode.window.show*Message` with items,
   *  which waits for the user. Never use it for approvals or questions. */
  export interface TransientMessageOptions {
    severity?: "info" | "warning" | "error"
    /** Countdown in ms; the shell bounds it. Default 8000. */
    durationMs?: number
  }
  /** API 2.2.0+. A notice that lives no longer than its owner. `owner` is a
   *  path inside the calling extension (e.g. `tab/<id>/resume`); closing an
   *  owner closes its notices and those of every nested path, and settles their
   *  pending result `undefined`. Without `durationMs` a notice with buttons
   *  waits for the user, as `vscode.window.show*Message` does. */
  export interface OwnedMessageOptions extends TransientMessageOptions {
    owner: string
  }
  /** API 2.6.0+. The size of a modal in CSS pixels; the program keeps it inside its window. */
  export interface ModalSize { width: number; height: number }
  export interface ModalOptions {
    enableScripts?: boolean
    localResourceRoots?: readonly Uri[]
    /** Whether Escape and a click beside it close it. Default true. */
    closable?: boolean
  }
  /** API 2.6.0+. A dialog of the whole program with a page of the extension in it: one
   *  in the middle of the window, over everything, in every mode. The program brings
   *  the ground, the corners, the shadow, the dimming, the keyboard and the way out;
   *  the page brings only its content, on a transparent background.
   *
   *  Its page lives from the start, unseen, so it can load and measure itself. `show`
   *  asks for its turn: one modal is on the screen at a time, the next waits, and it
   *  appears only with a finished picture of that size. A second `show` changes the
   *  size in one step. Closed, its page is gone; ending or reloading the extension
   *  takes its modals with it.
   *
   *  `closable = false` is for a moment in which closing would lose something. If the
   *  person tries to leave all the same, the program offers a way out of its own. */
  export interface Modal extends Disposable {
    readonly webview: Webview
    readonly viewType: string
    title: string
    closable: boolean
    readonly visible: boolean
    readonly onDidChangeVisibility: Event<boolean>
    /** `closed` by the person, `disposed` by the extension, `unshown` when it left
     *  without having been seen, which is no answer of the person. */
    readonly onDidDispose: Event<"closed" | "disposed" | "unshown">
    show(size: ModalSize): void
  }
  /** API 2.7.0+. What the program adds to the `webview` of a view whose page lives on
   *  while it is hidden. Set `outdated` when the page is not given something it would
   *  show, and clear it after posting what the page missed: shown again, the page comes
   *  on the screen with the new picture, not with the one from before. */
  export interface KaminWebview extends Webview {
    outdated?: boolean
  }
  export interface WindowApi {
    showTransientMessage(message: string, options?: TransientMessageOptions, ...items: string[]): Promise<string | undefined>
    /** API 2.2.0+ — feature-detect. */
    showOwnedMessage?(message: string, options: OwnedMessageOptions, ...items: string[]): Promise<string | undefined>
    /** API 2.2.0+ — close the notices of `owner` and every path under it. */
    closeMessages?(owner: string): void
    /** API 2.3.0+ — the paths of the files and folders on the OS clipboard, in
     *  their order; empty when it holds none. */
    readClipboardFiles?(): Promise<string[]>
    /** API 2.6.0+ — a dialog of the program with a page of the extension. */
    createModal?(viewType: string, title: string, options?: ModalOptions): Modal
  }

  export const version: string
  export const sessions: SessionsApi
  /** Absent before API 2.1.0 — feature-detect. */
  export const window: WindowApi | undefined
  /** API 2.4.0+ — in `deactivate()`: `closed` when the person closed the program, `update` when it restarts
   *  for one. Undefined for a reload of the extension, and when the program could not say. */
  export const exitReason: (() => 'closed' | 'update' | undefined) | undefined
}
