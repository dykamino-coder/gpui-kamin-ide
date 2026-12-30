//! Validate native snapshots before reconciliation or one-shot legacy import.
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { KaminProject, KaminSession } from "../../api/types.js"
import { JsonStore } from "../json-store.js"
import { record } from "../store-recovery.js"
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

type LegacyBridgeSavedSession = ReturnType<typeof legacyRow>

function legacyRow(value: unknown) {
  if (!record(value) || typeof value.conversationId !== "string" || !value.conversationId.trim()) throw new Error()
  const field = (key: string) => {
    const v = value[key]
    if (v == null) return undefined
    if (typeof v === "string") return v
    if (key === "label" && typeof v === "number" && Number.isFinite(v)) return String(v)
    throw new Error()
  }
  return { conversationId: value.conversationId, cwd: field("cwd"), label: field("label"), folderName: field("folderName"), lastActivity: field("lastActivity") }
}

function legacyPaths(): string[] {
  const appData = process.env.APPDATA
  return appData
    ? [
        join(appData, "open-claude-bridge-electron", "open-claude-bridge-config.json"),
        join(appData, "Electron", "open-claude-bridge-config.json"),
      ]
    : []
}

export async function readLegacySessions(beforeRemoval = false): Promise<(string | undefined)[]> {
  const files = await Promise.all(legacyPaths().map(async path => {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)) }
    catch (error) {
      if (beforeRemoval && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return undefined
    }
  }))
  return files
}

function bootFiles(): string[] {
  return legacyPaths().map(path => {
    try { return readFileSync(path, "utf8") } catch { return "" }
  })
}

export function bridgeIds(sessions: KaminSession[]): Set<string> {
  const ids = new Set<string>()
  for (const s of sessions) {
    const id = (s.metadata?.bridge as { conversationId?: string } | undefined)?.conversationId
    if (id) ids.add(id)
  }
  return ids
}

/** Deduplicate by conversation ID, including on forced reimport. */
export function seedSessions(state: { sessions: KaminSession[] }, findOrCreateProject: (path: string | null) => KaminProject, files: (string | undefined)[] = bootFiles(), beforeRemoval = false, seen = new Set<string>()): number {
  // A later delete must also win against an import already reading its source.
  for (const id of bridgeIds(state.sessions)) seen.add(id)
  const toMs = (v: string | undefined): number => {
    const t = v ? Date.parse(v) : NaN
    return Number.isFinite(t) ? t : Date.now()
  }
  // Validate both inputs before touching the live index. A partial import
  // must never give the uninstaller permission to remove the originals.
  const rows: LegacyBridgeSavedSession[] = []
  for (const file of files) {
    if (file === undefined) continue
    try {
      const raw: unknown = JSON.parse(file)
      if (!record(raw)) throw new Error()
      const groups = raw.savedSessionsByToken === undefined ? {} : raw.savedSessionsByToken
      if (!record(groups)) throw new Error()
      const lists = Object.values(groups)
      if (raw.savedSessions !== undefined) lists.push(raw.savedSessions)
      for (const list of lists) {
        if (!Array.isArray(list)) throw new Error()
        for (const entry of list) {
          try { rows.push(legacyRow(entry)) }
          catch (error) { if (beforeRemoval) throw error }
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

// The uninstall RPC authorizes removal. Check the actual published document
// with the boot repair rules, including rows deduplicated on a previous run.
export async function verifyImport(root: string, files: (string | undefined)[], expected: KaminSession[]): Promise<void> {
  const fail = (): never => { throw new Error("Cannot confirm Bridge import. The original files are still needed.") }
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(join(root, "sessions.json"))))
  if (!record(data)) return fail()
  repairSessions(data, fail)
  const saved = bridgeIds(data.sessions as KaminSession[])
  for (const id of bridgeIds(expected)) if (!saved.has(id)) fail()
  const current = await readLegacySessions(true)
  if (files.length !== current.length || files.some((text, i) => text !== current[i])) fail()
}
