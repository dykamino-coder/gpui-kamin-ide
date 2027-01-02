import type { KaminSession, SessionsSnapshot } from "../../api/types.js"

// Wire contract between the kamin-host PARENT (user-facing services + renderer
// WS link) and the forked ext-host CHILD (extension code). Both run the SAME
// bundle — the child is `node kamin-host.mjs --role=exthost` — so this one
// module fixes the shape for both sides. Frames ride the fork IPC channel via
// RpcEndpoint (structured clone preserves Uint8Array, unlike the stdio-JSON
// Rust link the parent uses upstream).
//
// The split exists for native-crash isolation: a segfault in an extension's
// native addon kills only the child; the parent (PTY, fs, index, renderer WS)
// survives and respawns it. JS-level uncaught throws stay contained in-process
// by the child's own handler (the Step-1 policy, now living in the child).
//
// Division of labour — the child is a full Node process with its own fs, so the
// pure fs/compute services that ONLY back the extension host (config, storage,
// documents, editors) RUN IN THE CHILD. Their one coupling to the host (config
// + storage follow the open folder) is a single string, supplied by the
// workspace-folder mirror. The parent keeps what the renderer also needs (fs
// ops, file queries, sessions, real workspace persistence, PTY); the child reaches
// those over RPC. Mirrored shared state: workspace folder, sessions, fs-watch.

/** The argv flag the parent forks the child with (`--role=exthost`). */
export const EXTHOST_ROLE_ARG = "role"
export const EXTHOST_ROLE_VALUE = "exthost"

// ─── parent → child ────────────────────────────────────────────────
/** Generic dispatch carrying every renderer-facing call routed to the child:
 *  ExtHost methods (snapshot/executeCommand/treeGetChildren/provideHover/…) AND
 *  the renderer's document/editor sync (doc:open/change/close/save,
 *  editor:active/selections). One boundary, a method→handler map on the child. */
export const CHILD_INVOKE = "exthost:invoke"
/** Child signals it has booted + activated its extensions. */
export const CHILD_READY = "exthost:ready"
export const CHILD_FLUSH = "exthost:flushStorage"
export const CHILD_STOP = "exthost:stop"
/** Deactivation ended. Both processes can flush together. Only the stop reply confirms storage. */
export const CHILD_DRAINING = "exthost:draining"
export const CHILD_RESTART = "exthost:restart"
/** Whether any extension listens to file events (boolean). */
export const CHILD_WATCHES = "exthost:watches"
export const CHILD_STOP_MS = 6_000
// Leave the process half a second to exit before the shell closes its job.
export const HOST_STOP_MS = 7_500

// Mirror pushes (fire-and-forget) keep the child's small shared-state copies
// fresh so the synchronous vscode getters read without a round-trip.
export const MIRROR_WORKSPACE = "mirror:workspace" // (path: string | null)
export const MIRROR_SESSIONS = "mirror:sessions" // SessionFrame → child, null → request a fresh snapshot
export const MIRROR_SESSIONS_ACTIVE = "mirror:sessions:active" // (KaminSession | null)
export const MIRROR_WATCH = "mirror:watch" // (WatchEvent[])

// ─── child → parent ────────────────────────────────────────────────
/** Initial shared state the child seeds at boot (ExtHostSeed). */
export const HOST_SEED = "host:seed"
/** Fire-and-forget renderer broadcast → parent `ws.broadcast(channel, payload)`. */
export const HOST_BROADCAST = "host:broadcast"
/** No renderer accepted this post frame; finish its child-side promises. */
export const HOST_WEBVIEW_REJECTED = "host:webviewRejected"
/** host→renderer request/response → parent `ws.request(method, ...params)`.
 *  Covers show*Message/InputBox/QuickPick, editor write-backs, and the secret
 *  seal/unseal DPAPI relay — every child path that ends at the renderer. */
export const HOST_REQUEST_RENDERER = "host:requestRenderer"
/** Raw fs op the parent owns (renderer shares it): (op, ...args). */
export const HOST_FS = "host:fs"
/** Queries over the files of the open folder: (op, argument). */
export const HOST_FILES = "host:files"
/** Sessions mutator the parent owns (renderer shares it): (op, ...args). */
export const HOST_SESSION = "host:session"
/** ops for the multiplexed HOST_FS channel (mirror of HostFs). */
export type HostFsOp =
  | "stat" | "readFile" | "writeFile" | "readDirectory"
  | "createDirectory" | "delete" | "rename" | "copy"

/** ops for HOST_FILES (WorkspaceHost). */
export type HostFilesOp = "findFiles" | "containedPatterns"

/** ops for the multiplexed HOST_SESSION channel (mirror of SessionsHost mutators). */
export type HostSessionOp = "create" | "setActive" | "update" | "delete"

/** Seed payload returned by HOST_SEED — the child roots / mirrors from this. */
export interface ExtHostSeed {
  dataDir: string
  builtinDir: string
  userExtDir: string
  workspaceFolder: string | null
  sessions: { snapshot: SessionsSnapshot | null; active: KaminSession | null }
}
