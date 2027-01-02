//! Validate native snapshots before reconciliation or one-shot legacy import.
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { KaminProject, KaminSession } from "../../api/types.js"
import { JsonStore } from "../json-store.js"
import { repairSessions } from "./store-repairs.js"
import { TabJournal } from "./tab-journal.js"
import type { Receipt } from "./strip-action.js"

export interface Persisted {
  projects: KaminProject[]
  sessions: KaminSession[]
  activeSessionId: string | null
  activeRevision?: number
  stripReceipt?: Receipt
  /** One-shot marker: the Electron Bridge's saved sessions have been seeded. */
  bridgeImported?: boolean
}

export function loadSessions(dataDir: string) {
  return new JsonStore<Persisted>(dataDir, "sessions", { projects: [], sessions: [], activeSessionId: null }, repairSessions, new TabJournal(dataDir))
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

/** One-shot legacy import across account buckets. Deduplicate by conversation ID, including on forced reimport. */
export function seedSessions(state: { sessions: KaminSession[] }, findOrCreateProject: (path: string | null) => KaminProject): number {
  const appData = process.env.APPDATA
  const files = appData
    ? [
        join(appData, "open-claude-bridge-electron", "open-claude-bridge-config.json"),
        join(appData, "Electron", "open-claude-bridge-config.json"),
      ]
    : []
  const seen = new Set<string>()
  for (const s of state.sessions) {
    const cid = (s.metadata?.bridge as { conversationId?: string } | undefined)?.conversationId
    if (cid) seen.add(cid)
  }
  const toMs = (v: string | undefined): number => {
    const t = v ? Date.parse(v) : NaN
    return Number.isFinite(t) ? t : Date.now()
  }
  let imported = 0
  for (const file of files) {
    let raw: { savedSessionsByToken?: Record<string, LegacyBridgeSavedSession[]> }
    try { raw = JSON.parse(readFileSync(file, "utf8")) as typeof raw } catch { continue }
    for (const arr of Object.values(raw.savedSessionsByToken ?? {})) {
      if (!Array.isArray(arr)) continue
      for (const es of arr) {
        if (!es.conversationId || seen.has(es.conversationId)) continue
        seen.add(es.conversationId)
        const proj = findOrCreateProject(es.cwd ?? null)
        const when = toMs(es.lastActivity)
        state.sessions = [...state.sessions, {
          id: randomUUID(),
          name: es.label ?? es.folderName ?? "Session",
          projectId: proj.id,
          open: false,
          lastOpened: when,
          createdAt: when,
          metadata: { bridge: { conversationId: es.conversationId } },
        }]
        imported++
      }
    }
  }
  return imported
}
