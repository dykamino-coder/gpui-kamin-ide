import { useEffect } from 'preact/hooks'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { showQuestion, settleQuestion } from '../signals/widgets'

export function useMcpElicitationPrompt(bridge: KaminBridgeApi): void {
  useEffect(() => {
    const offRequest = bridge.onMcpElicitation(req => showQuestion(req.tabId ?? '', 'mcpElicitation', req.requestId, req))
    const offResolved = bridge.onMcpElicitationResolved(id => settleQuestion(undefined, id, 'mcpElicitation'))
    return () => { offRequest(); offResolved() }
  }, [bridge])
}
