//! Одно решение для меню и поля ввода. Отказ запуска может прийти без
//! agent:preferences. Ошибка отдельного ответа не закрывает весь чат.
import { computed } from '@preact/signals'
import { LEGACY_ENGINE, type AgentEngine, type EngineRefusalKind, type TabInfo } from '@kamin/bridge-contracts/types'
import { engineAuth, engineBlock, engineCatalogs, engineInfo } from './agent'
import { activeTabId, tabs } from './tabs'
import { tabHibernation } from './ui'
import { waitingForSessionSlot } from '../lib/session-admission'

export interface EngineRefusal {
  engine: AgentEngine
  reason: string
  message: string
  next: string
  kind: EngineRefusalKind
}

export const shortReason: Record<EngineRefusalKind, string> = {
  'sign-in': 'Signed out', disabled: 'Disabled', limit: 'Limit reached', unavailable: 'Unavailable',
}

// Совместимость с сервером до появления engineRefusal.
function legacyKind(reason: string, name: string): EngineRefusalKind | undefined {
  if (/not (?:signed|logged) in|signed out|sign[- ]in (?:required|expired)|rejected the .*sign[- ]in/i.test(reason))
    return 'sign-in'
  if (/disabled by (?:the |an )?administrator|disabled on (?:this |the )?server/i.test(reason)) return 'disabled'
  if (/(?:usage|rate|quota|credit|request|weekly|daily)[_ -]limit|quota (?:exceeded|exhausted)|out of credits|hit your limit/i.test(reason))
    return 'limit'
  if (reason.includes(name) && /unavailable|not installed|cannot start|did not finish starting|could not check its sign-in/i.test(reason))
    return 'unavailable'
}

function refusal(engine: AgentEngine, kind: EngineRefusalKind, reason: string): EngineRefusal {
  const name = engineInfo(engine).name
  const refused = { engine, reason, kind }
  switch (kind) {
    case 'sign-in': return { ...refused, message: `${name} is signed out.`, next: 'Sign in on Bridge' }
    case 'disabled': return { ...refused, message: `${name} is disabled.`, next: 'Ask an admin to enable it.' }
    case 'limit': return { ...refused, message: `${name} reached its limit.`, next: 'Retry when the limit resets.' }
    default: return { ...refused, message: `${name} is unavailable.`, next: 'Retry when it’s back online.' }
  }
}

export function catalogRefusal(engine: AgentEngine, menu = false): EngineRefusal | null {
  const catalog = engineCatalogs.value[engine]
  const auth = engineAuth.value
  const reason = engineBlock(engine, auth, catalog)
  if (!reason) return null
  const state = auth?.[engine]
  const kind = state?.loggedIn === false && state.engineRefusal
  if (kind) return refusal(engine, kind, state.reason ?? reason)
  if (catalog?.unavailable) return refusal(engine, 'unavailable', reason)
  // For the menu only signedOut/loggedIn and explicit codes tell us the kind.
  return refusal(engine, menu ? 'sign-in' : legacyKind(reason, engineInfo(engine).name) ?? 'sign-in', reason)
}

/** An old server may return an error with a cached list for naming. It cannot
 *  offer that list for a pick. A missing answer remains retryable. */
export function menuRefusal(engine: AgentEngine): EngineRefusal | null {
  const active = activeEngineRefusal.value
  if (active?.engine === engine) return active
  const block = catalogRefusal(engine, true)
  if (block) return block
  const list = engineCatalogs.value[engine]
  return list?.error && !list.noReply ? refusal(engine, 'unavailable', list.error) : null
}

/** Чат не запущен, и запустить его движок сейчас нельзя. */
export function startRefusal(tab: TabInfo | undefined): EngineRefusal | null {
  return tab && !runs(tab) ? refusalOf(tab) : null
}

/** То же и для запущенного чата, если на сервере нет входа: новое сообщение
 *  движок не примет. Текущий ответ, остановка и консоль при этом работают.
 *  Отключённый движок и лимит запущенному чату не мешают. */
export function engineRefusal(tab: TabInfo | undefined): EngineRefusal | null {
  if (!tab || !runs(tab)) return startRefusal(tab)
  const signedOut = engineAuth.value?.[tab.engine ?? LEGACY_ENGINE]?.loggedIn === false ? refusalOf(tab) : null
  return signedOut?.kind === 'sign-in' ? signedOut : null
}

const runs = (tab: TabInfo): boolean =>
  tab.status !== 'error' && !tab.dormant && tabHibernation.value.get(tab.id) !== 'asleep' && tab.status !== 'connecting'

function refusalOf(tab: TabInfo): EngineRefusal | null {
  if (tab.resumeNotFound || waitingForSessionSlot(tab) || tab.transportFailure) return null
  const failed = tab.status === 'error'
  const engine = tab.engine ?? LEGACY_ENGINE
  if (failed && tab.engineRefusal) return refusal(engine, tab.engineRefusal, tab.error || shortReason[tab.engineRefusal])
  if (failed && tab.error) {
    const kind = legacyKind(tab.error, engineInfo(engine).name)
    if (kind) return refusal(engine, kind, tab.error)
    const block = catalogRefusal(engine)
    return block?.reason === tab.error ? block : null
  }
  return catalogRefusal(engine)
}

export const activeEngineRefusal = computed(() => engineRefusal(tabs.value.find(tab => tab.id === activeTabId.value)))
