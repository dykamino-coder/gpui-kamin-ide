import type { StartFrameFields } from './start.js'
import { historyModel } from './model-label.js'
import { cachePosition } from './jsonl-cache-order.js'

import type { AgentEngine, AgentEngineInfo } from './engine-description.js'
import type { SentRecord } from './sent-record.js'
import type { ConnectionConfig } from './tab-types.js'
import type { TabPermissions } from './tab-permissions.js'
import type { StartFields, TabPort } from './tab-ports.js'

export interface EngineHost {
  legacyEngine: AgentEngine
  knownEngines: readonly AgentEngineInfo[]
  port: TabPort
  permissions: TabPermissions
  config: ConnectionConfig
  authenticated(): boolean
  socketOpen(): boolean
  identityHeld(): boolean
  pendingNewConversation(): boolean
  conversationId(): string | null
  engines(): readonly AgentEngineInfo[]
  basePrompt(): string | undefined
  entries(): SentRecord[]
  infoChanged(effort?: string | null, model?: string | null): void
}
export class TabEngine implements StartFields {
  constructor(readonly host: EngineHost, config: ConnectionConfig) {
    this.engine = config.engine
    this.pendingModel = config.model ?? null
  }
  engine: AgentEngine | undefined
  pendingModel: string | null = null
  chosenModel: string | null = null
  lastModel: string | null = null
  lastEffort: string | null = null
  unsentEffort?: string | undefined
  unsentPick: { model: string; picked?: AgentEngine | undefined; shownTurn?: unknown } | null = null
  switchUndo: {
    engine: AgentEngine | undefined
    chosenModel: string | null
  } | null = null
  heldModelLists = new Map<AgentEngine, boolean>()
  /** A pick or a model list request waits for the session. */
  get unsent(): boolean { return !!this.unsentEffort || !!this.unsentPick || this.heldModelLists.size > 0 }

  changeEffort(effort: string): boolean {
    if (this.host.identityHeld() || this.host.pendingNewConversation() || this.switchUndo) return false
    const sent = this.host.authenticated() && this.host.port.send({ type: 'session:change-effort', effort })
    this.unsentEffort = sent ? undefined : effort
    return true
  }

  changeModel(model: string, picked?: AgentEngine, shownTurn?: unknown): void {
    const engine = picked ?? this.getEngine()
    const switching = engine !== this.getEngine()
    // One switch at a time: another while one runs (a second click) is not sent; the page shows the running one.
    if (switching && this.switchUndo) return
    const basePrompt = this.host.basePrompt()
    const common = { model, ...(basePrompt !== undefined ? { basePrompt } : {}) }
    const sent = this.host.authenticated() && this.host.port.send(switching
      ? { type: 'session:switch-engine', ...common, engine, keepHistory: true, ...(shownTurn === undefined ? {} : { shownTurn }) }
      : { type: 'session:change-model', ...common })
    if (!sent) {
      this.unsentPick = { model, picked, shownTurn }
      return
    }
    this.unsentPick = null
    if (switching) {
      this.unsentEffort = undefined
      this.switchUndo ??= { engine: this.host.config.engine, chosenModel: this.chosenModel }
      this.host.config = { ...this.host.config, engine }
    }
    this.chosenModel = model
  }

  updateBasePrompt(): void {
    const basePrompt = this.host.basePrompt()
    if (basePrompt === undefined || !this.host.socketOpen()) return
    this.host.port.send({ type: 'session:update-base-prompt', basePrompt })
  }

  settleEngineSwitch(ok: boolean): void {
    const undo = this.switchUndo
    this.switchUndo = null
    if (ok || !undo) return
    this.host.config = { ...this.host.config, engine: undo.engine }
    this.chosenModel = undo.chosenModel
  }

  getEngine(): AgentEngine {
    return this.engine ?? this.host.legacyEngine
  }

  hasConsole(): boolean {
    const id = this.getEngine()
    return (
      (this.host.engines().find((info) => info.id === id)?.hasConsole ??
        this.host.knownEngines.find((info) => info.id === id)?.hasConsole) === true
    )
  }

  engineModes(): AgentEngineInfo['modes'] {
    const id = this.getEngine()
    return this.host.engines().find(info => info.id === id)?.modes
      ?? this.host.knownEngines.find(info => info.id === id)?.modes ?? 'session'
  }

  requestCodexModels(): void {
    this.host.port.send({ type: 'codex:models' })
  }

  requestEngineModels(engine: AgentEngine, preferences = false, hold = false): boolean {
    const sent = this.host.port.send({
      type: 'engine:models',
      engine,
      ...(preferences ? { preferences: true } : {}),
    })
    if (!sent && hold) this.heldModelLists.set(engine, preferences || this.heldModelLists.get(engine) === true)
    return sent
  }

  setDefaultEngine(engine: AgentEngine): void {
    this.host.port.send({ type: 'agent:set-default-engine', engine })
  }

  noteSessionEngine(engine: AgentEngine | undefined, model: string | null | undefined): void {
    const requested = this.host.config.engine
    const sameEngine = !engine || !requested || engine === requested
    if (engine && engine !== this.engine) {
      if (this.engine) {
        this.unsentEffort = undefined
        this.host.config = { ...this.host.config, effort: undefined }
      }
      this.lastModel = this.lastEffort = null
      this.host.permissions.claudePermissions = undefined
      this.host.permissions.codexCollaboration = undefined
      this.host.permissions.appliedPermissionChoice = undefined
    }
    if (engine) {
      this.engine = engine
      if (!this.switchUndo && engine !== requested) {
        if (!sameEngine) this.chosenModel = null
        this.host.config = { ...this.host.config, engine }
      }
    }
    const lists = [...this.heldModelLists]
    this.heldModelLists.clear()
    for (const [id, preferences] of lists) this.requestEngineModels(id, preferences)
    // A reconnect before the first turn creates another empty session.
    // Keep a confirmed launch pick, without overwriting a later menu choice.
    if (sameEngine && !this.host.conversationId() && model === this.pendingModel) this.chosenModel ??= model
    this.pendingModel = null
    const pick = this.unsentPick
    this.unsentPick = null
    if (!pick) return
    const otherEngine = !!pick.picked && pick.picked !== this.getEngine()
    if (otherEngine || (sameEngine && model !== pick.model)) this.changeModel(pick.model, pick.picked, pick.shownTurn)
  }

  getLastModel(): string | null {
    return this.lastModel ?? historyModel(this.host.entries(), this.getEngine(), cachePosition) ?? null
  }

  noteSessionInfo(effort: string | null | undefined, model: string | null | undefined, frame: { type: string }): void {
    // What claude-bridge.getSessionInfo answers (commands for tests).
    if (effort) this.lastEffort = effort
    else if (effort === null) {
      // The model runs without a level: a reconnect must not ask for the old one.
      this.lastEffort = null
      this.host.config = { ...this.host.config, effort: undefined }
    }
    // The server queues changes at its CLI startup gate. Send before
    // notifyAuthenticated drains the user's first message into that gate.
    if (this.unsentEffort && (frame.type === 'session:created' || frame.type === 'session:started')) {
      if (this.unsentEffort === effort) this.unsentEffort = undefined
      else this.changeEffort(this.unsentEffort)
    }
    if (model) this.lastModel = model
    this.host.infoChanged(effort, model)
  }

  startFields(): StartFrameFields {
    const effort = this.unsentEffort || this.lastEffort || this.host.config.effort
    if (this.host.conversationId() && !this.host.pendingNewConversation())
      return { ...(this.engine ? { engine: this.engine } : {}), ...(effort ? { effort } : {}) }
    const pick = this.unsentPick
    const engine = pick?.picked ?? this.host.config.engine ?? this.engine
    if (pick) {
      this.chosenModel = pick.model
      this.host.config = { ...this.host.config, engine }
      this.unsentPick = null
    }
    const model = this.chosenModel ?? this.pendingModel
    return { ...(engine ? { engine } : {}), ...(model ? { model } : {}),
      ...(effort && engine === this.engine ? { effort } : {}) }
  }
}
