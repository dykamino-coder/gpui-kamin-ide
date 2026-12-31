import { openConsole } from '../../lib/open-console'
import { activeTabId } from '../../signals/tabs'
import { useBridge } from '../../hooks/useBridge'
import { Button } from './Button'

export function OpenTerminalButton({ class: className, primary = false }: { class?: string; primary?: boolean }) {
  const bridge = useBridge()
  return (
    <Button
      class={className}
      variant={primary ? 'primary' : 'secondary'}
      onClick={() => {
        const tabId = activeTabId.value
        if (tabId) openConsole(bridge, tabId)
      }}
    >
      Open terminal
    </Button>
  )
}
