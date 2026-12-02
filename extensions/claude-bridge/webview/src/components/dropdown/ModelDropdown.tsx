import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { Dropdown } from './Dropdown'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import styles from './ModelDropdown.module.css'
import { currentModel, DEFAULT_MODEL_ID } from '../../signals/ui'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId, tabs } from '../../signals/tabs'
import {
  codexCatalog,
  codexCatalogLoading,
  dashboardUrl,
  defaultEngine,
  engineAuth,
  engineBlock,
  engineCatalogs,
  NO_ENGINE_NOTICE,
} from '../../signals/agent'
import { ENGINE_ICON, ENGINE_NAME } from '../../lib/engine-icon'
import {
  MODEL_OPTIONS,
  agyEntryOf,
  agyModelOptions,
  engineOfModel,
  gptModelOptions,
  planModelSelection,
  selectedAgyOption,
  selectedGptOption,
  selectedModelOption,
  type ModelEngine,
} from '../../lib/model-options'

const MAIN_AGENT_DESCRIPTION: Record<ModelEngine, string> = {
  claude: 'New chats run Claude Code',
  codex: 'New chats run ChatGPT through Codex',
  antigravity: 'New chats run the Antigravity CLI',
}

export function ModelDropdown(): JSX.Element {
  const [open, setOpen] = useState(false)
  const bridge = useBridge()
  const tabId = activeTabId.value
  const activeTab = tabId ? tabs.value.find(t => t.id === tabId) : undefined
  const tabEngine: ModelEngine | null = activeTab ? (activeTab.engine ?? 'claude') : null
  const gpt = gptModelOptions(codexCatalog.value?.models ?? [])
  // Antigravity is offered once the server reports it (its sign-in state).
  const agyOffered = engineAuth.value?.antigravity !== undefined || tabEngine === 'antigravity'
  const agyCatalog = engineCatalogs.value.antigravity
  const agyModels = agyCatalog?.models ?? []
  const agy = agyModelOptions(agyModels)
  // An engine the server cannot run (signed out, or no codex) stays visible but
  // inert, with the reason; null = it runs (or the server has not said yet).
  const blocked: Record<ModelEngine, string | null> = {
    claude: engineBlock('claude', engineAuth.value, codexCatalog.value),
    codex: engineBlock('codex', engineAuth.value, codexCatalog.value),
    antigravity: engineBlock('antigravity', engineAuth.value, codexCatalog.value),
  }
  const engines: ModelEngine[] = agyOffered ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex']
  const noEngine = engines.every(engine => blocked[engine] !== null)
  const notice = blocked.codex ?? codexCatalog.value?.error?.message ?? null
  const agyNotice = blocked.antigravity ?? agyCatalog?.error ?? null

  // Per-tab model wins — the session's own history (JSONL → lastModel →
  // tab.model) is authoritative. For fresh sessions with no prior model, the
  // default is DEFAULT_MODEL_ID regardless of what the user last picked in a
  // different tab. `currentModel.value` is only consulted when there is no
  // active tab at all (e.g. landing screen). A GPT or Antigravity chat shows
  // its own engine's model.
  const model = activeTab ? (activeTab.model || (tabEngine === 'claude' ? DEFAULT_MODEL_ID : '')) : currentModel.value
  const current =
    tabEngine === 'codex' ? selectedGptOption(model, gpt)
      : tabEngine === 'antigravity' ? selectedAgyOption(model, agyModels)
        : selectedModelOption(model)
  const listed = tabEngine === 'codex' ? gpt : tabEngine === 'antigravity' ? agy : MODEL_OPTIONS
  const isOutsidePicker = !listed.some(option => option.value === current.value)

  // Load the engines' lists before the user can pick from them: ask once the
  // active chat is connected (the request rides its socket), then keep the
  // reply — opening the menu refreshes it but already shows the cached list.
  const tabConnected = activeTab?.status === 'connected'
  useEffect(() => {
    if (!tabId || !tabConnected) return
    if (!codexCatalog.peek()) {
      codexCatalogLoading.value = true
      bridge.requestCodexModels(tabId)
    }
    if (agyOffered && !engineCatalogs.peek().antigravity) bridge.requestEngineModels?.(tabId, 'antigravity')
  }, [tabId, tabConnected, agyOffered])

  function toggle(): void {
    const next = !open
    setOpen(next)
    // Fresh lists + account state every time the menu opens.
    if (next && tabId) {
      codexCatalogLoading.value = true
      bridge.requestCodexModels(tabId)
      if (agyOffered) bridge.requestEngineModels?.(tabId, 'antigravity')
    }
  }

  function handleSelect(value: string, engine: ModelEngine = engineOfModel(value)): void {
    setOpen(false)
    if (blocked[engine]) return
    const plan = planModelSelection(tabEngine, value, engine)
    if (plan.kind === 'remember') {
      currentModel.value = value
      return
    }
    if (plan.kind === 'new-chat') {
      bridge.newAgentSession(plan.engine, plan.model)
      return
    }
    // An Antigravity family already running: its variant is the Effort menu's.
    if (plan.kind === 'change' && engine === 'antigravity' && agyEntryOf(model, agyModels)?.model === value) return
    // 'switch': the same chat continues on the other agent (the connection
    // routes a model of another engine to an engine switch).
    if (plan.kind === 'change') currentModel.value = value
    if (tabId) bridge.changeModel(tabId, value, engine)
  }

  function openDashboard(): void {
    setOpen(false)
    void bridge.getConfig()
      .then(cfg => { if (cfg?.serverUrl) return bridge.openExternal(dashboardUrl(cfg.serverUrl)) })
      .catch(() => { /* no server configured: nothing to open */ })
  }

  function mainAgentDescription(engine: ModelEngine): string {
    const reason = blocked[engine]
    if (!reason) return MAIN_AGENT_DESCRIPTION[engine]
    const other = engines.find(e => e !== engine && !blocked[e])
    // Already the main agent: new chats open on a signed-in engine instead.
    if (defaultEngine.value === engine && other) return `${reason} New chats open on ${ENGINE_NAME[other]}.`
    return reason
  }

  function handleMainAgent(engine: ModelEngine): void {
    if (blocked[engine]) return
    defaultEngine.value = engine
    bridge.setDefaultEngine(tabId ?? '', engine)
  }

  const isSelected = (value: string): boolean => (model || current.value) === value
  const continues = (engine: ModelEngine, description: string): string =>
    tabEngine === null ? (engine === 'claude' ? description : `Opens a new ${ENGINE_NAME[engine]} chat`)
      : tabEngine !== engine ? `Continues this chat on ${ENGINE_NAME[engine]}`
        : description

  return (
    <Dropdown
      open={open}
      onToggle={toggle}
      align="right"
      trigger={
        <DropdownTrigger
          icon={current.icon}
          label={current.name}
          open={open}
        />
      }
    >
      {isOutsidePicker && (
        <DropdownOption
          icon={current.icon}
          name={current.name}
          description={current.description}
          selected
          onClick={() => setOpen(false)}
        />
      )}
      {noEngine && (
        <div class={styles.notice} role="status">
          {NO_ENGINE_NOTICE}{' '}
          <button type="button" class={styles.noticeLink} onClick={openDashboard}>Open the Bridge dashboard</button>
        </div>
      )}
      <div class={styles.groupLabel}>Claude</div>
      {blocked.claude && !noEngine && <div class={styles.notice} role="status">{blocked.claude}</div>}
      {MODEL_OPTIONS.map(opt => (
        <DropdownOption
          key={opt.value}
          icon={opt.icon}
          name={opt.name}
          description={continues('claude', opt.description)}
          selected={tabEngine !== 'codex' && tabEngine !== 'antigravity' && isSelected(opt.value)}
          disabled={blocked.claude !== null}
          onClick={() => handleSelect(opt.value, 'claude')}
        />
      ))}
      <div class={styles.groupLabel}>ChatGPT</div>
      {notice && !noEngine && <div class={styles.notice} role="status">{notice}</div>}
      {gpt.length === 0 && !notice && (
        <div class={styles.notice}>{codexCatalogLoading.value ? 'Loading GPT models…' : 'No GPT models reported by the server.'}</div>
      )}
      {gpt.map(opt => (
        <DropdownOption
          key={opt.value}
          icon={opt.icon}
          name={opt.name}
          description={continues('codex', opt.description)}
          selected={tabEngine === 'codex' && isSelected(opt.value)}
          disabled={blocked.codex !== null}
          onClick={() => handleSelect(opt.value, 'codex')}
        />
      ))}
      {agyOffered && <div class={styles.groupLabel}>Antigravity</div>}
      {agyOffered && agyNotice && !noEngine && <div class={styles.notice} role="status">{agyNotice}</div>}
      {agyOffered && agy.length === 0 && !agyNotice && (
        <div class={styles.notice}>{agyCatalog ? 'No Antigravity models reported by the server.' : 'Loading Antigravity models…'}</div>
      )}
      {agyOffered && agy.map(opt => (
        <DropdownOption
          key={`agy:${opt.value}`}
          icon={opt.icon}
          name={opt.name}
          description={continues('antigravity', opt.description)}
          selected={tabEngine === 'antigravity' && current.value === opt.value}
          disabled={blocked.antigravity !== null}
          onClick={() => handleSelect(opt.value, 'antigravity')}
        />
      ))}
      <div class={styles.groupLabel}>Main agent for new chats</div>
      {engines.map(engine => (
        <DropdownOption
          key={engine}
          icon={ENGINE_ICON[engine].replace(/^fas\s+/, '')}
          name={ENGINE_NAME[engine]}
          description={mainAgentDescription(engine)}
          selected={defaultEngine.value === engine}
          disabled={blocked[engine] !== null && defaultEngine.value !== engine}
          onClick={() => handleMainAgent(engine)}
        />
      ))}
    </Dropdown>
  )
}
