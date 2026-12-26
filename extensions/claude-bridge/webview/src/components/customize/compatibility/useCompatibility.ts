// The compatibility report: what each synced plugin gives each engine, with this
// host's MCP servers and the hooks that wait for approval. The host keeps it
// ready and says when it became another one (packages/host/main/plugins/compatibility-report.ts).
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { CompatibilityAsk, CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import { onPageShown } from '../../../lib/page-shown'
import type { PendingApproval } from '../hooks/hook-approval-queue'
import { ownErrors } from '../../../lib/own-errors'

interface Compatibility {
  /** The host's version of all of this; none while nothing current is known. */
  version?: string
  report: CompatibilityReport | null
  /** The host's MCP servers that a plugin declared, by plugin name. */
  mcp: Map<string, ExternalMcpServerInfo[]>
  /** Plugins whose hooks wait for the user's approval on this host, by plugin id. */
  waiting: Map<string, PendingApproval>
  error: string | null
}

export interface CompatibilityView extends Compatibility {
  clientVersion: string | null
  loading: boolean
  load: () => Promise<void>
}

const NOTHING: Compatibility = { report: null, mcp: new Map(), waiting: new Map(), error: null }

/** `cwd`: the chat folder whose project plugins count, as a chat there gets them; none reads the user's. */
export function useCompatibility(cwd: string | undefined): CompatibilityView {
  const bridge = useBridge()
  const [shown, setShown] = useState(NOTHING)
  const [loading, setLoading] = useState(true)
  const version = useRef<string | undefined>(undefined)
  const asks = useRef(0)

  function show(next: Compatibility): void {
    version.current = next.version
    setShown(next)
  }

  /** The last ask counts. An answer that nothing changed leaves the page as it is, its scroll too. */
  async function ask(read: CompatibilityAsk['read']): Promise<void> {
    const turn = ++asks.current
    if (read === 'again') setLoading(true)
    try {
      const request = (how: CompatibilityAsk['read']) => ownErrors(bridge).pluginCompatibility({ cwd, version: version.current, read: how })
      let answer = await request(read)
      if (turn !== asks.current) return
      if ('reading' in answer) {
        // What is shown is outdated and the current state is not known yet.
        show(NOTHING)
        setLoading(true)
        answer = await request('settled')
        if (turn !== asks.current) return
      }
      if ('state' in answer) {
        const { report, waiting, mcp: servers, error } = answer.state
        const mcp = new Map<string, ExternalMcpServerInfo[]>()
        for (const server of servers)
          if (server.pluginName) mcp.set(server.pluginName, [...(mcp.get(server.pluginName) ?? []), server])
        show({ version: answer.version, report, mcp, waiting: new Map(waiting.map(item => [item.pluginId, item])), error })
      }
    } catch (e) {
      if (turn !== asks.current) return
      show({ ...NOTHING, error: e instanceof Error ? e.message : String(e) })
    }
    setLoading(false)
  }

  const current = useRef(ask)
  current.current = ask
  // The host drops events for a hidden page: it asks again as it is shown.
  useLayoutEffect(() => onPageShown(() => void current.current('ready')), [])
  useEffect(() => { void ask('ready') }, [cwd])
  useEffect(() => {
    const changed = () => void current.current('settled')
    const stops = [bridge.onPluginCompatibilityChanged(changed), bridge.onMcpServersChanged(changed)]
    return () => { asks.current++; for (const stop of stops) stop() }
  }, [])
  return { ...shown, clientVersion: bridge.getVersion() || null, loading, load: () => ask('again') }
}
