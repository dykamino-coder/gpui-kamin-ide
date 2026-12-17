import type { Tab } from './tab-manager'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'

// A resume can open an older transcript in a compact/engine-switch chain.
// Keep the requested ID only while this tab owns the server-confirmed tip.
const resumes = new WeakMap<Tab, { requested: string; confirmed?: string }>()

export function rememberResume(tab: Tab, requested: string): void {
  resumes.set(tab, { requested })
}

export function confirmConversation(tab: Tab, id: string | null): void {
  const resume = resumes.get(tab)
  if (resume) {
    if (!id || (resume.confirmed && resume.confirmed !== id)) resumes.delete(tab)
    else resume.confirmed = id
  }
  tab.conversationId = id ?? undefined
}

export function matchesResume(tab: Tab, request: ConnectionConfig & { conversationId: string }): boolean {
  if (tab.config.serverUrl !== request.serverUrl || tab.config.token !== request.token) return false
  if (tab.conversationId === request.conversationId) return true
  const resume = resumes.get(tab)
  return !!resume && !!resume.confirmed && resume.confirmed === tab.conversationId && resume.requested === request.conversationId
}
