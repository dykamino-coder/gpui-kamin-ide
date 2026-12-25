// ConfigStore — KaminIDE VSIX.
//
// The Electron app persisted config via `electron-store` (electron/main/config/
// store.ts), which needs Electron's userData path. The VSIX persists the same
// shape to a JSON file in the extension's global-storage dir (passed in by the
// activator). Public API matches the original 1:1 so the copied IPC handlers
// and session callbacks work unchanged.
import fs from "fs"
import path from "path"
import { tokenHash } from "../../sync-namespace"
import { SettingsFile } from "../settings-file"
import { isAgentEngine, LEGACY_ENGINE, type AgentEngine, type ConnectionConfig, type SavedSession } from "../../shared/types"

const defaults: ConnectionConfig = { serverUrl: "ws://localhost:3456", token: "" }
/** Older clients stored `messageCount: 0` in every entry; it never was a count. */
const withoutCount = ({ messageCount: _, ...entry }: SavedSession & { messageCount?: unknown }): SavedSession => entry

export type LayoutState = import("@kamin/bridge-contracts/types").LayoutState

export interface NotificationsConfig { backgroundToasts: boolean }

export interface TerminalPrefs { useConptyDll: boolean }

interface StoreData {
  config: ConnectionConfig
  savedSessions: SavedSession[]
  savedSessionsByToken: Record<string, SavedSession[]>
  /** The user's standing instructions, keyed BY TOKEN (mirrors
   *  savedSessionsByToken): they belong to a workspace/account, so switching
   *  tokens must not carry someone else's prompt along. Sent with every
   *  session:create/resume and APPENDED to the technical system prompt. */
  basePromptByToken: Record<string, string>
  /** Last main agent the server reported for each token (agent:preferences).
   *  The server owns the setting; this copy lets the first new chat after a
   *  restart open on it before any socket has answered. */
  defaultEngineByToken?: Record<string, AgentEngine>
  layout: LayoutState
  notifications: NotificationsConfig
  terminal: TerminalPrefs
  /** One-shot marker: the Electron Bridge's saved sessions have been imported. */
  migratedFromElectron?: boolean
}

const notificationsDefaults: NotificationsConfig = { backgroundToasts: true }
const terminalPrefsDefaults: TerminalPrefs = { useConptyDll: false }

function tokenKey(token: string | undefined): string {
  if (!token) return "no-token"
  return tokenHash(token)
}

export class ConfigStore {
  private data: StoreData
  private readonly file: SettingsFile
  /** Nothing of an earlier use was found at this start: no connection of the person's own and no chat. */
  readonly firstUse: boolean
  private readonly listeners = new Set<(config: ConnectionConfig, previous: ConnectionConfig) => void>()

  constructor(storageDir: string, private readonly persistToken = true) {
    this.file = new SettingsFile(path.join(storageDir, "open-claude-bridge-config.json"),
      "Enter the server address and the token again in Customize → Settings.")
    this.data = this.load()
    const { config, savedSessions, savedSessionsByToken } = this.data
    this.firstUse = !config.token && !savedSessions.length && !Object.values(savedSessionsByToken).some(({ length }) => length > 0)
    // Container credentials come from process configuration, never this file.
    if (!persistToken) this.data.config = { ...this.data.config, token: "" }
  }

  private load(): StoreData {
    const base: StoreData = {
      config: { ...defaults },
      savedSessions: [],
      savedSessionsByToken: {},
      basePromptByToken: {},
      layout: {},
      notifications: { ...notificationsDefaults },
      terminal: { ...terminalPrefsDefaults },
    }
    const raw = this.file.read()
    return raw === 'unreadable' ? base : { ...base, ...(raw as Partial<StoreData> | undefined) }
  }

  private stored(data: StoreData): StoreData {
    return this.persistToken ? data : { ...data, config: { ...data.config, token: "" } }
  }

  private persist(): void {
    this.file.write(this.stored(this.data))
  }

  getTerminalPrefs(): TerminalPrefs {
    return { ...terminalPrefsDefaults, ...this.data.terminal }
  }

  setTerminalPrefs(patch: Partial<TerminalPrefs>): void {
    this.data.terminal = { ...this.getTerminalPrefs(), ...patch }
    this.persist()
  }

  getNotifications(): NotificationsConfig {
    return { backgroundToasts: this.data.notifications?.backgroundToasts !== false }
  }

  setNotifications(patch: Partial<NotificationsConfig>): void {
    if (typeof patch?.backgroundToasts !== 'boolean') return
    this.data.notifications = { backgroundToasts: patch.backgroundToasts }
    this.persist()
  }

  getLayout(): LayoutState {
    return this.data.layout ?? {}
  }

  setLayout(patch: Partial<LayoutState>): void {
    this.data.layout = { ...this.getLayout(), ...patch }
    this.persist()
  }

  get(): ConnectionConfig {
    return this.data.config
  }

  /** Throws when the connection did not reach the disk; the previous one stays in use then. */
  set(config: ConnectionConfig): void {
    const previous = this.data.config
    this.file.save(this.stored({ ...this.data, config }))
    this.data.config = config
    for (const listener of [...this.listeners]) listener(config, previous)
  }

  /** The connection this process was started with. It comes again with every
   *  start, so a disk that takes no writes does not stop the host. */
  useStarted(config: ConnectionConfig): void {
    this.data.config = config
    this.persist()
  }

  /** Called after a new connection was saved, in the order of registration. */
  onDidChange(listener: (config: ConnectionConfig, previous: ConnectionConfig) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private currentKey(): string {
    return tokenKey(this.get().token)
  }

  /** The user's standing instructions for the CURRENT token ('' when unset).
   *  Keyed by token like savedSessions — a different account must not inherit
   *  someone else's prompt. */
  getBasePrompt(): string {
    return (this.data.basePromptByToken ?? {})[this.currentKey()] ?? ''
  }

  setBasePrompt(text: string): void {
    const map = { ...(this.data.basePromptByToken ?? {}) }
    const trimmed = text.trim()
    if (trimmed) map[this.currentKey()] = trimmed
    else delete map[this.currentKey()] // empty = no prompt, don't keep a blank
    this.data.basePromptByToken = map
    this.persist()
  }

  /** The user's main agent for new chats under the current token. */
  getDefaultEngine(): AgentEngine {
    const value = (this.data.defaultEngineByToken ?? {})[this.currentKey()]
    return isAgentEngine(value) ? value : LEGACY_ENGINE
  }

  setDefaultEngine(engine: AgentEngine): void {
    if (this.getDefaultEngine() === engine) return
    this.data.defaultEngineByToken = { ...(this.data.defaultEngineByToken ?? {}), [this.currentKey()]: engine }
    this.persist()
  }

  getSavedSessions(): SavedSession[] {
    const map = this.data.savedSessionsByToken ?? {}
    const key = this.currentKey()
    if (map[key] && map[key].length > 0) return map[key].map(withoutCount)
    const legacy = this.data.savedSessions ?? []
    if (legacy.length > 0) {
      this.data.savedSessionsByToken = { ...map, [key]: legacy }
      this.data.savedSessions = []
      this.persist()
      return legacy.map(withoutCount)
    }
    return []
  }

  /** `continues`: the identity of the same chat this entry takes over. */
  addSavedSession(session: SavedSession, continues?: string): void {
    const map = this.data.savedSessionsByToken ?? {}
    const key = this.currentKey()
    const existing = map[key] ?? []
    const filtered = existing.filter((s) => s.conversationId !== session.conversationId && s.conversationId !== continues)
    filtered.unshift(session)
    this.data.savedSessionsByToken = { ...map, [key]: filtered.slice(0, 50) }
    this.persist()
  }

  removeSavedSession(conversationId: string): void {
    const map = this.data.savedSessionsByToken ?? {}
    const key = this.currentKey()
    const existing = map[key] ?? []
    this.data.savedSessionsByToken = { ...map, [key]: existing.filter((s) => s.conversationId !== conversationId) }
    this.persist()
  }

  /** One-shot migration: pull the Electron Bridge's saved sessions into this
   *  store so a user upgrading from the Electron app keeps their project/session
   *  list. Both stores use the identical `open-claude-bridge-config.json` shape
   *  and the SAME token-key hash (sha256(token)[:16]), so buckets merge directly
   *  by key. KaminIDE's own sessions win on conflict; the Electron ones are
   *  appended newest-first and capped at 50/token (parity with addSavedSession).
   *  Resume works because the transcripts live on the server, resolved by
   *  conversationId. Runs once (guarded); best-effort. */
  migrateFromElectron(): void {
    if (!this.persistToken || this.data.migratedFromElectron) return
    const appData = process.env.APPDATA
    const candidates = appData
      ? [
          path.join(appData, "open-claude-bridge-electron", "open-claude-bridge-config.json"),
          path.join(appData, "Electron", "open-claude-bridge-config.json"),
        ]
      : []
    const activityMs = (s: SavedSession): number => {
      const t = new Date(s.lastActivity).getTime()
      return Number.isFinite(t) ? t : Number(s.lastActivity) || 0
    }
    const map = { ...(this.data.savedSessionsByToken ?? {}) }
    let importedTokens = 0
    for (const file of candidates) {
      let raw: { config?: ConnectionConfig; savedSessionsByToken?: Record<string, SavedSession[]> }
      try {
        raw = JSON.parse(fs.readFileSync(file, "utf8")) as typeof raw
      } catch {
        continue // absent / unreadable — skip
      }
      // Adopt the Electron app's connection config (serverUrl + token) when this
      // KaminIDE install isn't signed in yet, so an upgrading user doesn't have
      // to re-enter their token on first launch.
      if (!this.data.config.token && raw.config?.token) {
        this.data.config = { ...this.data.config, ...raw.config }
      }
      const src = raw.savedSessionsByToken ?? {}
      for (const [key, sessions] of Object.entries(src)) {
        if (!Array.isArray(sessions) || sessions.length === 0) continue
        const byId = new Map<string, SavedSession>()
        for (const s of map[key] ?? []) if (s?.conversationId) byId.set(s.conversationId, s)
        for (const s of sessions) if (s?.conversationId && !byId.has(s.conversationId)) byId.set(s.conversationId, s)
        map[key] = [...byId.values()].sort((a, b) => activityMs(b) - activityMs(a)).slice(0, 50)
        importedTokens++
      }
    }
    this.data.savedSessionsByToken = map
    this.data.migratedFromElectron = true
    this.persist()
    if (importedTokens > 0) console.log(`[bridge] imported Electron saved sessions for ${importedTokens} token bucket(s)`)
  }
}
