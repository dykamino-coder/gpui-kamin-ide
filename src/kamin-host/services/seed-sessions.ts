//! Validate native snapshots before reconciliation or one-shot legacy import.
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { KaminProject, KaminSession } from "../../api/types.js"
import { JsonStore } from "../json-store.js"
import { repairSessions } from "./store-repairs.js"

export interface Persisted {
  projects: KaminProject[]
  sessions: KaminSession[]
  activeSessionId: string | null
  /** One-shot marker: the Electron Bridge's saved sessions have been seeded. */
  bridgeImported?: boolean
}

export function loadSessions(dataDir: string) {
  return new JsonStore<Persisted>(dataDir, "sessions", { projects: [], sessions: [], activeSessionId: null }, repairSessions)
}

export function reconcile(store: JsonStore<Persisted>) {
  const state = store.get()
  // Dormant chats get no live events until selected. Drop the old process's
  // indicators before the first snapshot. Reattached tabs report fresh state.
  for (const { metadata } of state.sessions) {
    delete metadata?.bridgeWorking
    delete metadata?.bridgeStatus
    delete metadata?.bridgeProblem
    delete metadata?.bridgeAsks
  }
  // Keep the active session open in both the sidebar and the file panel.
  if (state.activeSessionId) {
    const act = state.sessions.find((s) => s.id === state.activeSessionId)
    if (!act) state.activeSessionId = null
    else act.open = true // the active session is open by definition
  }
  return state
}

interface LegacyBridgeSavedSession { conversationId?: string; cwd?: string; label?: string; folderName?: string; lastActivity?: string }

function legacyPaths(): string[] {
  const appData = process.env.APPDATA
  return appData
    ? [
        join(appData, "open-claude-bridge-electron", "open-claude-bridge-config.json"),
        join(appData, "Electron", "open-claude-bridge-config.json"),
      ]
    : []
}

export async function readLegacySessions(beforeRemoval = false): Promise<string[]> {
  const files = await Promise.all(legacyPaths().map(async path => {
    try { return await readFile(path, "utf8") }
    catch (error) {
      if (beforeRemoval && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return undefined
    }
  }))
  return files.filter(file => file !== undefined)
}

function bootFiles(): string[] {
  return legacyPaths().map(path => {
    try { return readFileSync(path, "utf8") } catch { return "" }
  })
}

/** Deduplicate by conversation ID, including on forced reimport. */
export function seedSessions(state: { sessions: KaminSession[] }, findOrCreateProject: (path: string | null) => KaminProject, files = bootFiles(), beforeRemoval = false): number {
  const seen = new Set<string>()
  for (const s of state.sessions) {
    const cid = (s.metadata?.bridge as { conversationId?: string } | undefined)?.conversationId
    if (cid) seen.add(cid)
  }
  const toMs = (v: string | undefined): number => {
    const t = v ? Date.parse(v) : NaN
    return Number.isFinite(t) ? t : Date.now()
  }
  // Validate both inputs before touching the live index. A partial import
  // must never give the uninstaller permission to remove the originals.
  const rows: LegacyBridgeSavedSession[] = []
  for (const file of files) {
    try {
      const raw = JSON.parse(file) as { savedSessionsByToken?: Record<string, (LegacyBridgeSavedSession | null)[]> } | null
      const groups = raw?.savedSessionsByToken ?? {}
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof groups !== "object" || Array.isArray(groups)) throw new Error()
      for (const group of Object.values(groups)) {
        if (!Array.isArray(group)) throw new Error()
        for (const row of group) {
          if (!row?.conversationId || typeof row.conversationId !== "string") {
            if (beforeRemoval) throw new Error()
            continue
          }
          rows.push(row)
        }
      }
    } catch {
      if (beforeRemoval) throw new Error("Cannot read all saved Bridge sessions. The original files are still needed.")
    }
  }
  const added: KaminSession[] = []
  for (const es of rows) {
    if (!es.conversationId || seen.has(es.conversationId)) continue
    seen.add(es.conversationId)
    const proj = findOrCreateProject(es.cwd ?? null)
    const when = toMs(es.lastActivity)
    added.push({
      id: randomUUID(),
      name: es.label ?? es.folderName ?? "Session",
      projectId: proj.id,
      open: false,
      lastOpened: when,
      createdAt: when,
      metadata: { bridge: { conversationId: es.conversationId } },
    })
  }
  if (added.length) state.sessions = [...state.sessions, ...added]
  return added.length
}
