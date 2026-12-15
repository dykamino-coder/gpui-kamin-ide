import { useEffect } from 'preact/hooks'
import type { KaminBridgeApi } from '../../shared/types'
import { showQuestion, settleQuestion } from '../signals/widgets'

export function useMcpElicitationPrompt(bridge: KaminBridgeApi): void {
  useEffect(() => {
    const offRequest = bridge.onMcpElicitation(req => showQuestion('', 'mcpElicitation', req.requestId, req))
    const offResolved = bridge.onMcpElicitationResolved(id => settleQuestion('', id, 'mcpElicitation'))
    return () => { offRequest(); offResolved() }
  }, [bridge])
}
