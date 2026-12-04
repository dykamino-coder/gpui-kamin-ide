import { activeTabId } from '../../signals/tabs'
import { useBridge } from '../../hooks/useBridge'
import { Button } from './Button'

export function OpenTerminalButton({ class: className }: { class?: string }) {
  const bridge = useBridge()
  return (
    <Button
      class={className}
      onClick={() => {
        const tabId = activeTabId.value
        if (tabId) bridge.openPermissionConsole(tabId)
      }}
    >
      Open terminal
    </Button>
  )
}
