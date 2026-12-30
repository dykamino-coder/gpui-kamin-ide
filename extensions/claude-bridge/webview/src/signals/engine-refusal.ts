//! Одно решение для меню и поля ввода. Отказ запуска может прийти без
//! agent:preferences. Ошибка отдельного ответа не закрывает весь чат.
import { computed } from '@preact/signals'
import { LEGACY_ENGINE, type AgentEngine, type TabInfo } from '@kamin/bridge-contracts/types'
import { engineAuth, engineBlock, engineCatalogs, engineInfo } from './agent'
import { activeTabId, tabs } from './tabs'
import { tabHibernation } from './ui'
import { waitingForSessionSlot } from '../lib/session-admission'

export interface EngineRefusal {
  engine: AgentEngine
  reason: string
  message: string
  next: string
  kind: 'sign-in' | 'disabled' | 'limit' | 'unavailable'
}

export function engineRefusal(tab: TabInfo | undefined): EngineRefusal | null {
  if (!tab || tab.resumeNotFound || waitingForSessionSlot(tab) || tab.transportFailure) return null
  const failed = tab.status === 'error'
  if (!failed && !tab.dormant && tabHibernation.value.get(tab.id) !== 'asleep' && tab.status !== 'connecting') return null
  const engine = tab.engine ?? LEGACY_ENGINE
  const name = engineInfo(engine).name
  const block = engineBlock(engine, engineAuth.value, engineCatalogs.value[engine])
  const error = failed ? tab.error : undefined
  // Старый сервер даёт при остановке только текст session:error.
  const reason = error || block
  if (!reason) return null
  const refused = { engine, reason }
  if (/not (?:signed|logged) in|signed out|sign[- ]in (?:required|expired)|rejected the .*sign[- ]in/i.test(reason))
    return { ...refused, kind: 'sign-in', message: `${name} is signed out.`, next: 'Sign in on Bridge' }
  if (/disabled by (?:the |an )?administrator|disabled on (?:this |the )?server/i.test(reason))
    return { ...refused, kind: 'disabled', message: `${name} is disabled.`, next: 'Ask an admin to enable it.' }
  if (failed && /(?:usage|rate|quota|credit|request|weekly|daily)[_ -]limit|quota (?:exceeded|exhausted)|out of credits|hit your limit/i.test(reason))
    return { ...refused, kind: 'limit', message: `${name} reached its limit.`, next: 'Retry when the limit resets.' }
  if (reason === block || (reason.includes(name) && /unavailable|not installed|cannot start|did not finish starting|could not check its sign-in/i.test(reason)))
    return { ...refused, kind: 'unavailable', message: `${name} is unavailable.`, next: 'Retry when it’s back online.' }
  return null
}

export const activeEngineRefusal = computed(() => engineRefusal(tabs.value.find(tab => tab.id === activeTabId.value)))
