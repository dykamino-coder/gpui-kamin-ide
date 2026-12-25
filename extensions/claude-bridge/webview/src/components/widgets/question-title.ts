import { tabs } from '../../signals/tabs'
import { engineName } from '../../lib/engine-icon'

export function questionTitle(tabId: string, isPlan: boolean): string {
  if (isPlan) return 'Plan Review'
  const engine = tabs.value.find(tab => tab.id === tabId)?.engine
  return engine ? engineName(engine) + ' is asking' : 'Question'
}
