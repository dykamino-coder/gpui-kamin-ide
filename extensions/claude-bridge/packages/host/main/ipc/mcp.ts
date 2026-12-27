import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { McpServerManager } from '../mcp/manager'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { listMcpRegistry } from '../mcp/registry'
import { canonicalResource } from '../mcp/oauth-resource'

export interface McpIpcContext {
  config: () => { serverUrl?: string; token?: string } | null | undefined
  getMcpServerManager: () => McpServerManager | null
  openUrlInBrowser: (url: string) => Promise<void>
}

export function registerMcpIPC(ctx: McpIpcContext): void {
  const mgr = () => ctx.getMcpServerManager()
  const signIns = new Map<string, AbortController>()

  ipcMain.handle('mcp:get-servers', () => {
    return mgr()?.getServers() ?? []
  })

  // MCP subsystem readiness for the webview's input-bar gate. Was UNHANDLED, so
  // every getMcpStatus() logged "unimplemented invoke channel: mcp:status" — and
  // the webview re-polls it on each reconnect/iframe-reload, so a churn storm
  // (e.g. a freeze→reload loop) spammed the host log with hundreds of warns.
  // Ready = the manager is initialized (the webview treats anything but `false`
  // as ready; see useBridgeListeners).
  ipcMain.handle('mcp:status', () => {
    return mgr() != null
  })

  ipcMain.handle('mcp:add-server', async (_event: IpcMainInvokeEvent, config: Omit<ExternalMcpServerConfig, 'id'>) => {
    const manager = mgr()
    if (!manager) return null
    if (config.type === 'stdio' && config.command === 'kamin:github-mcp-server') {
      const { installGitHubMcp } = await import('../mcp/github-preset')
      const { readGitHubMirror } = await import('../mcp/download-mirrors')
      const { serverUrl, token } = ctx.config() ?? {}
      const checkConnection = () => {
        const current = ctx.config()
        if (serverUrl !== current?.serverUrl || token !== current?.token)
          throw new Error('Bridge connection changed. Please retry.')
      }
      const mirror = await readGitHubMirror(serverUrl, token)
      checkConnection()
      const command = await installGitHubMcp(config.env, mirror)
      checkConnection()
      if (manager !== mgr()) throw new Error('Connector manager restarted. Please retry.')
      return manager.addInstalledPreset({ ...config, command })
    }
    return manager.addServer(config)
  })

  ipcMain.handle('mcp:update-server', (_event: IpcMainInvokeEvent, id: string, config: Partial<Omit<ExternalMcpServerConfig, 'id'>>) => {
    return mgr()?.updateServer(id, config) ?? null
  })

  ipcMain.handle('mcp:remove-server', (_event: IpcMainInvokeEvent, id: string) => {
    signIns.get(id)?.abort()
    return mgr()?.removeServer(id)
  })

  ipcMain.handle('mcp:toggle-server', (_event: IpcMainInvokeEvent, id: string, enabled: boolean) => {
    if (!enabled) signIns.get(id)?.abort()
    return mgr()?.toggleServer(id, enabled)
  })

  ipcMain.handle('mcp:test-server', (_event: IpcMainInvokeEvent, id: string) => {
    return mgr()?.testServer(id) ?? { ok: false, tools: [], error: 'Manager not initialized' }
  })

  // Replay the per-server ring buffer.
  ipcMain.handle('mcp:get-test-log', (_event: IpcMainInvokeEvent, id: string) => {
    return mgr()?.getTestLog(id) ?? []
  })

  ipcMain.handle('mcp:clear-test-log', (_event: IpcMainInvokeEvent, id: string) => {
    mgr()?.clearTestLog(id)
  })

  // ─── OAuth flow for MCP servers ──────────────────────
  ipcMain.handle('mcp:oauth-connect', async (_event: IpcMainInvokeEvent, id: string) => {
    const mcpServerManager = mgr()
    if (!mcpServerManager) return { ok: false, error: 'Manager not initialized' }
    const server = mcpServerManager.getServers().find(s => s.id === id)
    if (!server?.oauth) return { ok: false, error: 'Server is not configured for OAuth' }

    signIns.get(id)?.abort()
    const attempt = new AbortController()
    signIns.set(id, attempt)
    const { signal } = attempt
    const check = () => {
      signal.throwIfAborted()
      if (mgr() !== mcpServerManager) throw new Error('Connector manager restarted. Please retry.')
    }
    try {
      const { discoverAuthorizationServerMetadata, authorize, registerOAuthClient } = await import('../mcp/oauth-flow')
      const { registrationFor } = await import('../mcp/oauth-store')
      const request: typeof fetch = (url, init) => fetch(url, { ...init, signal })
      check()
      const metadata = await discoverAuthorizationServerMetadata(server.oauth.authServerUrl, request)
      check()
      const callbackPort = server.oauth.callbackPort && server.oauth.callbackPort > 0
        ? server.oauth.callbackPort
        : 38976
      const redirectUri = `http://localhost:${callbackPort}/callback`

      let clientId = server.oauth.clientId
      let clientSecret = server.oauth.clientSecret

      if ((!clientId || clientId.trim() === '') && server.url) {
        const registered = registrationFor(server.url)
        if (registered) {
          ({ clientId, clientSecret } = registered)
          await mcpServerManager.setOAuthClientCredentials(id, clientId, clientSecret)
        }
      }

      if ((!clientId || clientId.trim() === '') && metadata.registration_endpoint) {
        const candidateNames = ['Claude Code', 'Codex', 'Cursor', `KBridge · ${server.name}`]
        let registered: { client_id: string; client_secret?: string } | null = null
        let lastErr: Error | null = null
        for (const clientName of candidateNames) {
          try {
            registered = await registerOAuthClient(metadata.registration_endpoint, {
              client_name: clientName,
              redirect_uris: [redirectUri],
              scope: server.oauth.scope,
            }, request)
            break
          } catch (e) {
            lastErr = e instanceof Error ? e : new Error(String(e))
            if (!lastErr.message.includes('HTTP 403')) throw lastErr
          }
        }
        if (!registered) throw lastErr ?? new Error('DCR failed for all allowlisted client_name values')
        check()
        clientId = registered.client_id
        clientSecret = registered.client_secret
        await mcpServerManager.setOAuthClientCredentials(id, clientId, clientSecret)
      }
      if (!clientId || clientId.trim() === '') {
        return { ok: false, error: 'This service accepts only programs it knows, and there is no client ID for it. Edit the connector and enter its client ID and secret.' }
      }
      check()
      const tokens = await authorize({
        signal,
        metadata,
        clientId,
        clientSecret,
        scope: server.oauth.scope,
        callbackPort,
        serverId: id,
        resource: canonicalResource(server.url),
        openAuthorizationUrl: async (url) => { await ctx.openUrlInBrowser(url) },
      })
      check()
      await mcpServerManager.saveOAuthTokens(id, {
        ...tokens,
        authServerUrl: server.oauth.authServerUrl,
        lastRefreshAt: Date.now(),
      })
      check()
      await mcpServerManager.toggleServer(id, true)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      if (signIns.get(id) === attempt) signIns.delete(id)
    }
  })

  ipcMain.handle('mcp:oauth-disconnect', async (_event: IpcMainInvokeEvent, id: string) => {
    signIns.get(id)?.abort()
    await mgr()?.clearOAuthTokens(id)
    return { ok: true }
  })

  ipcMain.handle('mcp:oauth-status', (_event: IpcMainInvokeEvent, id: string) => {
    return { connected: mgr()?.hasOAuthTokens(id) ?? false }
  })

  // ─── MCP resources / prompts ────────────────────────
  ipcMain.handle('mcp:get-resources', (_event: IpcMainInvokeEvent, id: string) => {
    return mgr()?.getResources(id) ?? []
  })
  ipcMain.handle('mcp:read-resource', async (_event: IpcMainInvokeEvent, id: string, uri: string) => {
    try {
      const result = await mgr()?.readResource(id, uri)
      return { ok: true, result }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('mcp:get-prompts', (_event: IpcMainInvokeEvent, id: string) => {
    return mgr()?.getPrompts(id) ?? []
  })
  ipcMain.handle('mcp:get-prompt', async (_event: IpcMainInvokeEvent, id: string, name: string, args?: Record<string, unknown>) => {
    try {
      const result = await mgr()?.getPromptContent(id, name, args)
      return { ok: true, result }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── MCP official registry ───
  // Share only in-flight reads. A subsequent refresh always starts a new listing.
  let listing: ReturnType<typeof listMcpRegistry> | undefined
  ipcMain.handle('mcp:registry-list', () =>
    listing ??= listMcpRegistry().finally(() => { listing = undefined }))
}
