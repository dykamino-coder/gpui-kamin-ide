//! Create projects and sessions only against a loaded native snapshot.
import { randomUUID } from "node:crypto"
import { normalize } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { KaminProject, KaminSession } from "../../api/types.js"
import type { Persisted } from "./seed-sessions.js"

export function projectFor(state: Persisted, folderPath: string | null): KaminProject {
  const norm = folderPath === null ? null : normalize(folderPath)
  const existing = state.projects.find((p) => p.folderPath === norm)
  if (existing) return existing
  const proj: KaminProject = { id: randomUUID(), folderPath: norm, createdAt: Date.now() }
  state.projects = [...state.projects, proj]
  return proj
}

export function appendSession(state: Persisted, projectId: string, name?: string): KaminSession {
  const count = state.sessions.filter((s) => s.projectId === projectId).length
  const session: KaminSession = {
    id: randomUUID(),
    name: name ?? `Session ${String(count + 1)}`,
    projectId,
    open: true, // a freshly created session is active (a titlebar tab)
    lastOpened: Date.now(),
    createdAt: Date.now(),
  }
  state.sessions = [...state.sessions, session]
  state.activeSessionId = session.id
  return session
}

/** Only an explicit selection can reopen a closed chat. */
export function nextOpen(rows: readonly KaminSession[], preferredProject?: string): string | null {
  let first: string | null = null
  for (const row of rows) {
    if (!row.open) continue
    if (preferredProject === undefined || row.projectId === preferredProject) return row.id
    first ??= row.id
  }
  return first
}

// Bridge reports visibility twice per activation. These indicators describe
// this process only. They may ride along on a later snapshot, like before.
const indicators = new Set(["bridgeShowing", "bridgeWorking", "bridgeStatus", "bridgeProblem", "bridgeAsks"])
const lasting = (metadata: KaminSession["metadata"]) =>
  Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => !indicators.has(key)))

/** A switch repeats the layout, permissions, name and conversation the chat already has. */
export function changesSaved(row: KaminSession, patch: Partial<KaminSession>): boolean {
  return Object.entries(patch).some(([key, value]) => key === "metadata"
    ? !isDeepStrictEqual(lasting(row.metadata), lasting(patch.metadata))
    : !isDeepStrictEqual(row[key as keyof KaminSession], value))
}
