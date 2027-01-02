//! Native session mutations publish snapshots to the shell and extension listeners.
import type { KaminSession, SessionsSnapshot } from "../../api/types.js"
import type { JsonStore } from "../json-store.js"
import { loadSessions, reconcile, seedSessions, type Persisted } from "./seed-sessions.js"
import { appendSession, nextOpen, projectFor } from "./session-records.js"
import { ordered } from "./strip-action.js"

let store: JsonStore<Persisted>
// Through which shell click the current decision is ordered, even when
// closing the last session left no session to carry the answer.
let shellThrough: number | undefined
const state = (): Persisted => store.get()
export const strip = ordered(() => store)
export const sessionsAvailable = (): boolean => store.available
let broadcast: (channel: string, payload: unknown) => void = () => { /* set in initSessions */ }

const changeListeners = new Set<(snap: SessionsSnapshot) => void>()
const activeListeners = new Set<(session: KaminSession | null) => void>()

export function initSessions(dataDir: string, bc: (channel: string, payload: unknown) => void): void {
  const source = loadSessions(dataDir)
  store = source
  shellThrough = undefined
  broadcast = bc
  const start = (late: boolean) => {
    if (source !== store) return
    reconcile(store)
    const imported = importBridgeSessions()
    if (late && !imported) publish(true)
  }
  if (source.available) start(false)
  else source.onRecovery(() => { start(true) })
}

function importBridgeSessions(force = false): number {
  if (state().bridgeImported && !force) return 0
  const imported = seedSessions(state(), findOrCreateProject)
  state().bridgeImported = true
  if (imported > 0) {
    emit(!force)
    console.info(`[sessions] seeded ${imported} Electron Bridge session(s) into the project tree`)
  } else {
    store.set(state())
  }
  return imported
}

/** Force a deduplicated rescan before the old Bridge configuration is removed. */
export function reimportBridgeSessions(): number {
  return importBridgeSessions(true)
}

function snapshot(): SessionsSnapshot {
  const { projects, sessions, activeSessionId, activeRevision = 0 } = state()
  return { projects, sessions, activeSessionId, activeRevision }
}

function emit(activeChanged: boolean, choice?: number, tabs?: readonly string[]): void {
  if (activeChanged) state().activeRevision = (state().activeRevision ?? 0) + 1
  store.set(state(), tabs)
  publish(activeChanged, choice)
}

// The shell listens over WS. The extension host also needs both in-process
// buses, including an active selection after a delayed initial snapshot.
function publish(activeChanged: boolean, choice?: number): void {
  const snap = snapshot()
  broadcast("kamin:sessions:changed", choice ? { ...snap, shellChoice: choice } : snap)
  for (const fn of changeListeners) fn(snap)
  if (activeChanged) {
    const active = getActiveSession()
    // Only the activation carries the shell click. Never persist it in a session.
    if (choice) shellThrough = choice
    const event = active && shellThrough
      ? { ...active, ...(choice ? { shellChoice: choice } : { shellThrough }) }
      : active
    for (const fn of activeListeners) fn(event)
  }
}

export function listSessions(): SessionsSnapshot { return snapshot() }

export function onSessionsChange(fn: (snap: SessionsSnapshot) => void): { dispose(): void } {
  changeListeners.add(fn); return { dispose: () => { changeListeners.delete(fn) } }
}
export function onActiveSessionChange(fn: (session: KaminSession | null) => void): { dispose(): void } {
  activeListeners.add(fn); return { dispose: () => { activeListeners.delete(fn) } }
}

export function getActiveSession(): KaminSession | null {
  return state().sessions.find((s) => s.id === state().activeSessionId) ?? null
}

/** Folder the active session's project points at (null = "No folder" or none). */
export function getActiveProjectFolder(): string | null {
  const active = getActiveSession()
  if (!active) return null
  return state().projects.find((p) => p.id === active.projectId)?.folderPath ?? null
}

const findOrCreateProject = (path: string | null) => projectFor(state(), path)
const addSession = (projectId: string, name?: string) => appendSession(state(), projectId, name)

export function newSessionInFolder(folderPath: string): KaminSession {
  const proj = findOrCreateProject(folderPath)
  const session = addSession(proj.id)
  emit(true)
  return session
}

/** New session under `projectId` (defaults to the active session's project, else
 *  a "No folder" bucket). Becomes active. */
export function newSession(projectId?: string, name?: string): KaminSession {
  let pid = projectId ?? getActiveSession()?.projectId ?? state().projects[0]?.id
  pid ??= findOrCreateProject(null).id
  const session = addSession(pid, name)
  emit(true)
  return session
}

/** New session in the synthetic "No folder" project (created on demand). */
export function newNoFolderSession(): KaminSession {
  const session = addSession(findOrCreateProject(null).id)
  emit(true)
  return session
}

function patchSession(id: string, patch: Partial<KaminSession>): void {
  state().sessions = state().sessions.map((s) => (s.id === id ? { ...s, ...patch } : s))
}

export function renameSession(id: string, name: string): SessionsSnapshot {
  // An explicit user rename is sticky: mark it so the Bridge's CLI auto-title
  // (updateSession below) can't silently overwrite it. Cleared when the user
  // asks to regenerate the title from chat (metadata.nameSetByUser = false).
  const cur = state().sessions.find((s) => s.id === id)
  patchSession(id, { name, metadata: { ...cur?.metadata, nameSetByUser: true } })
  emit(false); return snapshot()
}
/** Persist a session's restorable UI state (open files + panel layout + web URL).
 *  Shallow-merge: only the provided slices are written (the sync sends all three). */
export function setSessionState(
  id: string,
  state: Pick<KaminSession, "editorState" | "layout" | "webUrl">,
): SessionsSnapshot {
  patchSession(id, state); emit(false); return snapshot()
}
export function setSessionColor(id: string, color: string | null): SessionsSnapshot {
  // Clear by omitting the key (exactOptionalPropertyTypes forbids color: undefined).
  state().sessions = state().sessions.map((s) => {
    if (s.id !== id) return s
    const next = { ...s }
    if (color) next.color = color
    else delete next.color
    return next
  })
  emit(false)
  return snapshot()
}
export function setSessionPinned(id: string, pinned: boolean): SessionsSnapshot {
  patchSession(id, { pinned }); emit(false); return snapshot()
}
/** Update pin state and shallow-merge `name`/`metadata` (the Phase-3 Bridge-VSIX control path). */
export function updateSession(id: string, patch: { name?: string; pinned?: boolean; metadata?: Record<string, unknown> }): KaminSession | null {
  const cur = state().sessions.find((s) => s.id === id)
  if (!cur) return null
  const merged: Partial<KaminSession> = {}
  // Merge metadata FIRST so a same-call flag change (e.g. clearing nameSetByUser
  // alongside a name) is visible to the name guard below. Always an object.
  const nextMeta: Record<string, unknown> = { ...cur.metadata, ...patch.metadata }
  if (typeof patch.pinned === 'boolean') merged.pinned = patch.pinned
  if (patch.metadata !== undefined) merged.metadata = nextMeta
  // Auto-title (the Bridge's only caller with `name`) must not clobber a name
  // the user set by hand — unless that stickiness has been explicitly cleared.
  if (patch.name !== undefined && nextMeta.nameSetByUser !== true) merged.name = patch.name
  patchSession(id, merged)
  emit(false)
  return state().sessions.find((s) => s.id === id) ?? null
}

export function deleteSession(id: string): SessionsSnapshot {
  const wasActive = state().activeSessionId === id
  const victim = state().sessions.find((s) => s.id === id)
  state().sessions = state().sessions.filter((s) => s.id !== id)
  if (wasActive) state().activeSessionId = nextOpen(state().sessions, victim?.projectId)
  emit(wasActive)
  return snapshot()
}

/** Delete a whole project (folder group) + every session under it. Empty or
 *  not — the sessions' server-side PTYs detach and are reaped server-side. */
export function deleteProject(projectId: string): SessionsSnapshot {
  const active = getActiveSession()
  const removedActive = active?.projectId === projectId
  state().sessions = state().sessions.filter((s) => s.projectId !== projectId)
  state().projects = state().projects.filter((p) => p.id !== projectId)
  if (removedActive) state().activeSessionId = nextOpen(state().sessions)
  emit(removedActive)
  return snapshot()
}

/** Move `id` to sit before `beforeId` in the stored order (null → to the end).
 *  The renderer's titlebar tab strip reorders by dragging; the array order is
 *  the source of truth for tab order. */
export function moveSessionBefore(id: string, beforeId: string | null): SessionsSnapshot {
  const moved = state().sessions.find((s) => s.id === id)
  if (!moved) return snapshot()
  const rest = state().sessions.filter((s) => s.id !== id)
  const idx = beforeId ? rest.findIndex((s) => s.id === beforeId) : -1
  if (idx < 0) rest.push(moved)
  else rest.splice(idx, 0, moved)
  state().sessions = rest
  emit(false)
  return snapshot()
}

// The shell receives the full list through sessions:changed and needs only the selection in the reply.
// `again` (Retry of a switch the chat never confirmed) re-announces the active session to its owner.
export function setActiveSession(id: string | null): SessionsSnapshot
export function setActiveSession(id: string | null, reply: unknown, again?: unknown, choice?: unknown): Pick<SessionsSnapshot, "activeSessionId">
export function setActiveSession(id: string | null, reply?: unknown, again?: unknown, choice?: unknown): Pick<SessionsSnapshot, "activeSessionId"> {
  const session = id === null ? null : state().sessions.find((s) => s.id === id)
  // Legacy callers explicitly activate a session. Numbered shell clicks
  // distinguish opening a closed row from selecting an already open tab.
  const allowed = !session || session.open === true || again === "open" || choice === undefined
  if (allowed && session !== undefined && (state().activeSessionId !== id || (session && !session.open) || again === "again")) {
    state().activeSessionId = id
    if (session) patchSession(session.id, { lastOpened: Date.now(), open: true })
    emit(true, typeof choice === "number" && Number.isSafeInteger(choice) ? choice : undefined, session ? [session.id] : [])
  } else if (typeof choice === "number" && Number.isSafeInteger(choice)) {
    // Refused click on a session that has closed. Re-announce the decision
    // to its page without recording a different selection or opening a tab.
    publish(true, choice)
  }
  const { activeSessionId, activeRevision } = snapshot()
  const answer = choice === undefined ? { activeSessionId } : { activeSessionId, activeRevision }
  return reply === "active-only" ? answer : snapshot()
}

/** Publish one strip change and one selection. Bridge owns SessionEnd for
 *  each open → closed transition, whether the user chose one chat or many. */
function closeTabs(match: (row: KaminSession) => boolean): SessionsSnapshot {
  const current = state()
  const closing = new Set(current.sessions.filter(match).map(row => row.id))
  if (!closing.size) return snapshot()
  const switchTab = current.activeSessionId !== null && closing.has(current.activeSessionId)
  const rows = current.sessions.map(row => closing.has(row.id) ? { ...row, open: false } : row)
  current.sessions = rows
  if (switchTab) current.activeSessionId = nextOpen(rows)
  emit(switchTab, undefined, [...closing])
  return snapshot()
}

export const deactivateSession = (id: string): SessionsSnapshot => closeTabs(row => row.id === id)
export const closeUnpinned = (): SessionsSnapshot => closeTabs(row => !!row.open && !row.pinned)
