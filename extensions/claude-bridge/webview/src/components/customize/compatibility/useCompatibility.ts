// The compatibility report: the server reads what each synced plugin gives each
// engine (`GET /api/sync/:tokenId/compatibility`); a plugin's MCP servers run on
// this host, so their live state comes from it, joined here by plugin name.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import { onPageShown } from '../../../lib/page-shown'
import { serverFetch } from '../../../lib/server-fetch'
import type { PendingApproval } from '../hooks/hook-approval-queue'

async function tokenId(token: string): Promise<string> {
  const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

export interface CompatibilityState {
  report: CompatibilityReport | null
  /** The host's MCP servers that a plugin declared, by plugin name. */
  mcp: Map<string, ExternalMcpServerInfo[]>
  /** Plugins whose hooks wait for the user's approval on this host, by plugin id: the server never sees them. */
  waiting: Map<string, PendingApproval>
  clientVersion: string | null
  loading: boolean
  error: string | null
  load: () => Promise<void>
}

/** `cwd`: the chat folder whose project plugins count, as a chat there gets them; none reads the user's. */
export function useCompatibility(cwd: string | undefined): CompatibilityState {
  const bridge = useBridge()
  const [report, setReport] = useState<CompatibilityReport | null>(null)
  const [mcp, setMcp] = useState(new Map<string, ExternalMcpServerInfo[]>())
  const [waiting, setWaiting] = useState(new Map<string, PendingApproval>())
  const [clientVersion, setClientVersion] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const latest = useRef(0)

  // Loads overlap (a review is announced twice): only the last one shows.
  async function load(): Promise<void> {
    const run = ++latest.current
    const current = () => run === latest.current
    setLoading(true)
    setError(null)
    try {
      setClientVersion(bridge.getVersion() || null)
      const servers = await bridge.getMcpServers().catch(() => [] as ExternalMcpServerInfo[])
      if (!current()) return
      const byPlugin = new Map<string, ExternalMcpServerInfo[]>()
      for (const server of servers ?? [])
        if (server.pluginName) byPlugin.set(server.pluginName, [...(byPlugin.get(server.pluginName) ?? []), server])
      setMcp(byPlugin)
      const pending = await bridge.hooksListPendingPluginApprovals().catch(() => [] as PendingApproval[])
      if (!current()) return
      setWaiting(new Map((pending ?? []).map(item => [item.pluginId, item])))
      const cfg = await bridge.getConfig()
      if (!current()) return
      if (!cfg?.serverUrl || !cfg?.token) {
        setError('Connect to a Bridge server to see what each engine supports.')
        return
      }
      const httpUrl = cfg.serverUrl.replace(/^ws(s?):\/\//, 'http$1://')
      const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
      const resp = await serverFetch(bridge, httpUrl, `/api/sync/${await tokenId(cfg.token)}/compatibility${query}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
      })
      if (!current()) return
      if (!resp.ok) {
        setError(resp.error || `The server answered ${resp.status}.`)
        return
      }
      const data = resp.data as CompatibilityReport | null
      if (!data || !Array.isArray(data.plugins)) {
        setError('The server did not answer with a compatibility report. It may be older than this client.')
        return
      }
      setReport(data)
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (current()) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    const stops = [bridge.onPluginHooksReviewed(() => void load()), onPageShown(() => void load())]
    return () => { for (const stop of stops) stop() }
  }, [cwd])
  return { report, mcp, waiting, clientVersion, loading, error, load }
}
