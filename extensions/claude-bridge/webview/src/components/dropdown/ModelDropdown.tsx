import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { Dropdown } from './Dropdown'
import { EngineIcon } from '../common/EngineIcon'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import { MenuKeys } from './MenuKeys'
import { SubmenuPanel, submenuInline } from './SubmenuPanel'
import styles from './ModelDropdown.module.css'
import { currentEffort, currentModel } from '../../signals/ui'
import { useBridge } from '../../hooks/useBridge'
import {
  effortMenuOptions,
  effortShown,
  pickedEffortByTab,
  pickedEffortFor,
} from './effort-state'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { switchTurnSnapshot } from '../../signals/switch-turn-snapshot'
import {
  catalogRequest,
  catalogsLoading,
  dashboardUrl,
  defaultEngine,
  engineAuth,
  engineBlock,
  engineCatalogs,
  engineInfo,
  namingModels,
  noEngineNotice,
  offeredEngines,
  requestingCatalog,
  serverListsEngines,
} from '../../signals/agent'
import {
  DEFAULT_MODEL_ID,
  entryOf,
  historyModel,
  modelOptions,
  modelsOf,
  pickedModel,
  planModelSelection,
  selectedOption,
  type ModelEngine,
} from '../../lib/model-options'
import { LEGACY_ENGINE, type AgentEngineInfo } from '../../../shared/types'

/** The submenu keys of the settings rows (engine rows use the engine id). */
const EFFORT_ROW = 'effort-level'
const MAIN_AGENT = 'main-agent'

/** The model selector, two levels deep: one row per engine of the server's
 *  registry (its icon, name, the chat's model when the chat runs it, and why
 *  it cannot run when it cannot), each opening a submenu with that engine's
 *  models; a last row sets the main agent for new chats. Built from the
 *  registry and each engine's list (engine:models), never from engine names. */
export function ModelDropdown(): JSX.Element {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  // A model of another engine picked in a chat: the switch it means, asked
  // before it happens (the chat moves to that engine, its history with it).
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null)
  const bridge = useBridge()
  const tabId = activeTabId.value
  const activeTab = tabId ? tabs.value.find(t => t.id === tabId) : undefined
  const tabEngine: ModelEngine | null = activeTab ? (activeTab.engine ?? LEGACY_ENGINE) : null
  const shownEngine = tabEngine ?? LEGACY_ENGINE
  const engines = offeredEngines.value
  const catalogs = engineCatalogs.value
  const models = (engine: ModelEngine) => modelsOf(engine, catalogs[engine]?.models)
  // An engine the server cannot run (signed out, not installed) stays visible
  // but inert, with the reason; null = it runs (or the server has not said yet).
  const blocked = (engine: ModelEngine): string | null => engineBlock(engine, engineAuth.value, catalogs[engine])
  const noEngine = engines.length > 0 && engines.every(info => blocked(info.id) !== null)

  // Per-tab model wins — the session's own history (JSONL → lastModel →
  // tab.model) is authoritative. A dormant chat reports none: its history's
  // last answer names it. A fresh chat without either shows its engine's
  // default; `currentModel` is only consulted when there is no active tab.
  const shownModels = models(shownEngine)
  const model = activeTab
    ? (activeTab.model || historyModel(jsonlEntriesByTab.value.get(activeTab.id)) ||
      shownModels.find(m => m.isDefault)?.model || (shownEngine === LEGACY_ENGINE ? DEFAULT_MODEL_ID : ''))
    : currentModel.value
  const shownEngineInfo = engineInfo(shownEngine, engines)
  // Named by the engine's list, or its last one while the list is not here
  // (a reopened chat, a read that failed): a name, not an internal id.
  const current = selectedOption(model, namingModels(shownEngine), shownEngineInfo)
  const currentEntry = model ? entryOf(model, shownModels) : undefined
  const effortEntry = currentEntry ?? shownModels.find(m => m.isDefault)
  const effortCurrent = effortShown(activeTab, pickedEffortFor(tabId), effortEntry)
  const effortOptions = effortMenuOptions(effortEntry, shownEngineInfo, effortCurrent)
  const showEffort = effortOptions.length > 0

  // Load the engines' lists before the user can pick from them: ask once the
  // active chat is connected (the request rides its socket), then keep the
  // reply — opening the menu refreshes them but already shows the cached ones.
  const tabConnected = activeTab?.status === 'connected'
  // A server without engine:models (no registry in agent:preferences) gets
  // only the list request it knows; an engine it has no list for is not asked.
  const listsEngines = serverListsEngines.value
  function ask(id: ModelEngine, preferences: boolean): boolean {
    if (!tabId) return false
    const request = catalogRequest(id)
    if (!request) return false
    // A host without the request has no reply to wait for: never "loading".
    if (!(request === 'codex:models' ? bridge.requestCodexModels : bridge.requestEngineModels)) return false
    requestingCatalog(id)
    if (request === 'codex:models') bridge.requestCodexModels?.(tabId)
    else bridge.requestEngineModels?.(tabId, id, preferences)
    return true
  }
  useEffect(() => {
    // The server's age arrives with its first agent:preferences: ask after it.
    if (!tabId || !tabConnected || listsEngines === null) return
    for (const info of engines) {
      if (engineCatalogs.peek()[info.id] || catalogsLoading.peek().has(info.id)) continue
      ask(info.id, false)
    }
  }, [tabId, tabConnected, listsEngines, engines.map(info => info.id).join()])

  function toggle(): void {
    const next = !open
    setOpen(next)
    setExpanded(null)
    setPendingSwitch(null)
    // Fresh lists every time the menu opens, and one fresh sign-in state.
    if (next && tabId) {
      let preferences = true
      for (const info of engines) if (ask(info.id, preferences)) preferences = false
    }
  }

  function close(): void {
    setOpen(false)
    setExpanded(null)
    setPendingSwitch(null)
  }

  function handleSelect(value: string, engine: ModelEngine, name: string): void {
    if (blocked(engine)) return close()
    const entry = entryOf(value, models(engine))
    // The chat's level goes with it when the new model has it.
    const picked = entry ? pickedModel(entry, activeTab?.effort) : value
    const plan = planModelSelection(tabEngine, picked, engine)
    // Another engine's model never moves the chat by itself: the switch is
    // said and confirmed first, for every engine alike.
    if (plan.kind === 'switch') {
      setPendingSwitch({ engine, model: picked, name })
      return
    }
    close()
    if (plan.kind === 'remember') {
      currentModel.value = picked
      return
    }
    if (plan.kind === 'new-chat') {
      bridge.newAgentSession(plan.engine, plan.model)
      return
    }
    // The chat's own family again: its variant is the Effort menu's.
    if (entry && entry === currentEntry) return
    currentModel.value = picked
    if (tabId) bridge.changeModel(tabId, picked, engine)
  }

  /** The confirmed switch: the same chat continues on the other agent (the
   *  connection routes a model of another engine to an engine switch, and the
   *  transcript shows its divider). */
  function confirmSwitch(): void {
    const pending = pendingSwitch
    close()
    if (!pending || !tabId || blocked(pending.engine)) return
    bridge.changeModel(tabId, pending.model, pending.engine, switchTurnSnapshot(jsonlEntriesByTab.peek().get(tabId) ?? []))
  }

  function openDashboard(): void {
    close()
    void bridge.getConfig()
      .then(cfg => { if (cfg?.serverUrl) return bridge.openExternal(dashboardUrl(cfg.serverUrl)) })
      .catch(() => { /* no server configured: nothing to open */ })
  }

  function mainAgentDescription(info: AgentEngineInfo): string {
    const reason = blocked(info.id)
    if (!reason) return info.newChats
    const other = engines.find(e => e.id !== info.id && !blocked(e.id))
    // Already the main agent: new chats open on a signed-in engine instead.
    if (defaultEngine.value === info.id && other) return `${reason} New chats open on ${other.name}.`
    return reason
  }

  function handleMainAgent(engine: ModelEngine): void {
    close()
    if (blocked(engine)) return
    defaultEngine.value = engine
    bridge.setDefaultEngine(tabId ?? '', engine)
  }

  function handleEffortSelect(value: string): void {
    close()
    if (value === 'auto') return
    if (!shownEngineInfo.reportsEffort) {
      if (tabId) pickedEffortByTab.value = new Map(pickedEffortByTab.value).set(tabId, value)
      else currentEffort.value = value
    }
    if (!tabId) {
      const variant = effortEntry?.efforts?.[value]
      if (variant) currentModel.value = variant
      return
    }
    bridge.changeEffort(tabId, value)
  }

  // What a pick in an engine's submenu does when it is not the chat's own
  // engine: said once, at the top of the submenu, not under every model.
  const pickNote = (info: AgentEngineInfo): string | null =>
    tabEngine === null ? (info.id === LEGACY_ENGINE ? null : `A pick opens a new ${info.name} chat.`)
      : tabEngine !== info.id ? `A pick continues this chat on ${info.name}.`
        : null

  const inline = submenuInline()
  const toggleRow = (key: string) => setExpanded(expanded === key ? null : key)

  return (
    <Dropdown
      open={open}
      onToggle={toggle}
      align="right"
      trigger={
        <DropdownTrigger
          icon={<EngineIcon engine={shownEngine} />}
          // Which engine runs the chat, named beside its model whenever there
          // is a choice: two engines can list the same model.
          owner={engines.length > 1 ? shownEngineInfo.name : null}
          label={current.name}
          secondaryLabel={showEffort ? effortCurrent.name : null}
          open={open}
        />
      }
    >
      <MenuKeys open={open} expanded={expanded !== null} onExpand={setExpanded}>
        {noEngine && (
          <div class={styles.notice} role="status">
            {noEngineNotice(engines.map(info => info.name))}{' '}
            <button type="button" class={styles.noticeLink} onClick={openDashboard}>Open the Bridge dashboard</button>
          </div>
        )}
        {engines.map(info => {
          const reason = noEngine ? null : (blocked(info.id) ?? catalogs[info.id]?.error ?? null)
          const options = modelOptions(models(info.id), info)
          const isTabEngine = info.id === shownEngine
          // A chat on a model its engine does not list still shows it, checked.
          const outside = isTabEngine && model && !options.some(option => option.value === current.value)
          const empty = options.length === 0 && !reason
            ? (catalogsLoading.value.has(info.id) || (!catalogs[info.id] && catalogRequest(info.id) !== null)
              ? `Loading ${info.name} models…`
              : `No ${info.name} models reported by the server.`)
            : null
          return (
            <EngineRow
              key={info.id}
              id={info.id}
              icon={<EngineIcon info={info} muted={blocked(info.id) !== null} />}
              name={info.name}
              detail={reason}
              current={isTabEngine ? current.name : null}
              expanded={expanded === info.id}
              inline={inline}
              onExpand={() => setExpanded(info.id)}
              onToggle={() => toggleRow(info.id)}
            >
              {pendingSwitch?.engine === info.id && (
                <SwitchConfirm engine={info.name} model={pendingSwitch.name} onConfirm={confirmSwitch} onCancel={() => setPendingSwitch(null)} />
              )}
              {options.length > 0 && !reason && pickNote(info) && <div class={styles.submenuNote}>{pickNote(info)}</div>}
              {outside && (
                <DropdownOption icon={<EngineIcon info={info} />} name={current.name} description={current.description} selected onClick={close} />
              )}
              {empty && <div class={styles.notice}>{empty}</div>}
              {options.map(option => (
                <DropdownOption
                  key={`${info.id}:${option.value}`}
                  icon={<EngineIcon info={info} />}
                  name={option.name}
                  description={option.description}
                  selected={isTabEngine && option.value === current.value}
                  disabled={blocked(info.id) !== null}
                  onClick={() => handleSelect(option.value, info.id, option.name)}
                />
              ))}
            </EngineRow>
          )
        })}
        {/* A setting, not an engine: set apart under its own heading. */}
        <div class={`${styles.groupLabel} ${styles.settingsLabel}`}>Settings</div>
        {showEffort && (
          <EngineRow
            id={EFFORT_ROW}
            icon={<i class={`fas ${effortCurrent.icon}`} />}
            name="Effort level"
            detail={null}
            current={effortCurrent.name}
            expanded={expanded === EFFORT_ROW}
            inline={inline}
            onExpand={() => setExpanded(EFFORT_ROW)}
            onToggle={() => toggleRow(EFFORT_ROW)}
          >
            <div class={styles.submenuNote}>
              Higher effort gives more thorough answers, but takes longer and uses more of your limit.
            </div>
            {effortOptions.map(option => (
              <DropdownOption
                key={option.value}
                icon={option.icon}
                name={option.name}
                badge={option.recommended ? 'Recommended' : undefined}
                description={option.description}
                selected={effortCurrent.value === option.value}
                onClick={() => handleEffortSelect(option.value)}
              />
            ))}
          </EngineRow>
        )}
        <EngineRow
          id={MAIN_AGENT}
          icon={<EngineIcon engine={defaultEngine.value} />}
          name="Main agent for new chats"
          detail={null}
          current={engineInfo(defaultEngine.value, engines).name}
          expanded={expanded === MAIN_AGENT}
          inline={inline}
          onExpand={() => setExpanded(MAIN_AGENT)}
          onToggle={() => toggleRow(MAIN_AGENT)}
        >
          {engines.map(info => (
            <DropdownOption
              key={info.id}
              icon={<EngineIcon info={info} />}
              name={info.name}
              description={mainAgentDescription(info)}
              selected={defaultEngine.value === info.id}
              disabled={blocked(info.id) !== null && defaultEngine.value !== info.id}
              onClick={() => handleMainAgent(info.id)}
            />
          ))}
        </EngineRow>
      </MenuKeys>
    </Dropdown>
  )
}

interface PendingSwitch {
  engine: ModelEngine
  model: string
  /** The model's name in the menu. */
  name: string
}

interface SwitchConfirmProps {
  engine: string
  model: string
  onConfirm: () => void
  onCancel: () => void
}

/** The question a pick of another engine's model asks: the chat moves to that
 *  engine with its history, and the transcript marks where. */
export function SwitchConfirm({ engine, model, onConfirm, onCancel }: SwitchConfirmProps): JSX.Element {
  return (
    <div class={styles.switchConfirm} role="group" aria-label={`Switch this chat to ${engine}`}>
      <div class={styles.switchText}>
        Switch this chat to <strong>{engine}</strong> with {model}? The conversation so far goes with it.
      </div>
      <div class={styles.switchActions}>
        <button type="button" class={styles.switchPrimary} onClick={onConfirm}>Switch to {engine}</button>
        <button type="button" class={styles.switchCancel} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

interface EngineRowProps {
  id: string
  icon: JSX.Element
  name: string
  /** Why the engine cannot run, under its name. */
  detail: string | null
  /** The chat's model, right-aligned, on the row of the chat's engine. */
  current: string | null
  expanded: boolean
  inline: boolean
  onExpand: () => void
  onToggle: () => void
  children: ComponentChildren
}

/** A first-level row and its submenu. Hover opens the submenu beside the menu,
 *  a click or Enter / → opens it (in place on a narrow screen). */
function EngineRow({ id, icon, name, detail, current, expanded, inline, onExpand, onToggle, children }: EngineRowProps): JSX.Element {
  return (
    <>
      <div
        class={`perm-option ${styles.engineRow}${expanded ? ` ${styles.engineRowOpen}` : ''}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={expanded ? 'true' : 'false'}
        tabIndex={-1}
        data-menu-row={id}
        // Hover opens the submenu and takes the focus, so one row is current.
        onMouseEnter={inline ? undefined : (event: MouseEvent) => { onExpand(); (event.currentTarget as HTMLElement).focus() }}
        onClick={onToggle}
      >
        <span class="perm-option-icon">{icon}</span>
        <div class="perm-option-info">
          <div class="perm-option-name">{name}</div>
          {detail && <div class="perm-option-desc">{detail}</div>}
        </div>
        {current && <span class={styles.current}>{current}</span>}
        <i class={`fas ${inline ? (expanded ? 'fa-chevron-down' : 'fa-chevron-right') : 'fa-chevron-right'} ${styles.chevron}`} />
      </div>
      <SubmenuPanel open={expanded} inline={inline} label={name}>
        {children}
      </SubmenuPanel>
    </>
  )
}
