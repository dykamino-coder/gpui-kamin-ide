//! Страница Zen просит показать консоли холста, обычная — свою панель.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let focus: string | undefined
export function openConsole(bridge: KaminBridgeApi, tabId: string): void {
  const show = (window as Window & { __kaminShowConsoles?: () => void }).__kaminShowConsoles
  if (!show) return bridge.openPermissionConsole(tabId)
  focus = tabId
  show()
}

export function requestedConsole(tabId: string): boolean {
  const requested = focus === tabId
  focus = undefined
  return requested
}
