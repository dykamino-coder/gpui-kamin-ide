// The compatibility report: the server reads what each synced plugin gives each
// engine (`GET /api/sync/:tokenId/compatibility`); a plugin's MCP servers run on
// this host, so their live state comes from it, joined here by plugin name.
import { useEffect, useState } from 'preact/hooks'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import { usePageRead } from '../../../lib/page-shown'
import { serverFetch } from '../../../lib/server-fetch'
import type { PendingApproval } from '../hooks/hook-approval-queue'

async function tokenId(token: string): Promise<string> {
  const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

/** One answer of the host and the server together: the card joins them, so a
 *  part from another moment would show a plugin as it never was. */
interface Compatibility {
  report: CompatibilityReport | null
  /** The host's MCP servers that a plugin declared, by plugin name. */
  mcp: Map<string, ExternalMcpServerInfo[]>
  /** Plugins whose hooks wait for the user's approval on this host, by plugin id: the server never sees them. */
  waiting: Map<string, PendingApproval>
  clientVersion: string | null
  error: string | null
}

export interface CompatibilityState extends Compatibility {
  loading: boolean
  load: () => Promise<void>
}

const NOTHING: Compatibility = { report: null, mcp: new Map(), waiting: new Map(), clientVersion: null, error: null }

/** `cwd`: the chat folder whose project plugins count, as a chat there gets them; none reads the user's. */
export function useCompatibility(cwd: string | undefined): CompatibilityState {
  const bridge = useBridge()
  const [shown, setShown] = useState(NOTHING)
  const [loading, setLoading] = useState(true)

  async function read(): Promise<Partial<Compatibility>> {
    const servers = await bridge.getMcpServers().catch(() => [] as ExternalMcpServerInfo[])
    const mcp = new Map<string, ExternalMcpServerInfo[]>()
    for (const server of servers ?? [])
      if (server.pluginName) mcp.set(server.pluginName, [...(mcp.get(server.pluginName) ?? []), server])
    // Approved hooks still on their way to the server are in neither answer: wait for them.
    const pending = await bridge.hooksListPendingPluginApprovals({ uploaded: true })
    const waiting = new Map((pending ?? []).map(item => [item.pluginId, item]))
    const cfg = await bridge.getConfig()
    if (!cfg?.serverUrl || !cfg?.token) return { error: 'Connect to a Bridge server to see what each engine supports.' }
    const httpUrl = cfg.serverUrl.replace(/^ws(s?):\/\//, 'http$1://')
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
    const resp = await serverFetch(bridge, httpUrl, `/api/sync/${await tokenId(cfg.token)}/compatibility${query}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    })
    if (!resp.ok) return { error: resp.error || `The server answered ${resp.status}.` }
    const report = resp.data as CompatibilityReport | null
    if (!report || !Array.isArray(report.plugins))
      return { error: 'The server did not answer with a compatibility report. It may be older than this client.' }
    return { report, mcp, waiting, error: null }
  }

  const { known, reread: load } = usePageRead(async (latest) => {
    setLoading(true)
    const next = await read().catch(e => ({ error: e instanceof Error ? e.message : String(e) }))
    if (!latest()) return
    setShown(before => ({ ...before, ...next, clientVersion: bridge.getVersion() || null }))
    setLoading(false)
  })

  useEffect(() => {
    void load()
    return bridge.onPluginHooksReviewed(() => void load())
  }, [cwd])
  return { ...(known ? shown : NOTHING), loading: loading || !known, load }
}
