// IPC for the Hooks customize tab. Acts as a thin wrapper around the
// bridge's `/api/hooks/*` endpoints (read-only views) plus host-side
// settings.json mutations (install template, toggle, delete).

import { BridgeHttp, bridgeHttpBase, type HttpAnswer, type RouteArgs } from '@kamin/bridge-client/http'
import type { HttpRouteName } from '@kamin/bridge-contracts/http-routes'
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { editHook, type HookDraft } from './hook-edit'
import os from 'os'
import path from 'path'
import { readJsonObject, writeJsonAtomic } from '../json-settings'
import { bridgeStatePath } from '../bridge-state'
import { announceHookReview, getHookApprovalReviewMarker, hookApprovalOf, listPendingHookApprovals, requestProjectHookApproval, reviewedHashes, trackHookUpload, type SeenReview } from '../sync/hook-approvals'
import { readEffectivePluginManifestSync } from '../plugin-helpers'
import { installedPluginsFile } from '../plugins/installed'
import { findPluginManifest } from '../plugins/manifest-file'
import { forceSync, type ForceSyncContext as HooksIpcContext } from '../sync/force-sync'
import { homeSyncSettings } from '../sync/home-sync'
import { watchOpenedProjects } from '../sync/project-hooks'
import { refreshComponents } from '../sync/sync-client'

export type { HooksIpcContext }

interface MinimalHookCmd {
  type: string
  command?: string
  args?: string[]
  prompt?: string
  url?: string
  server?: string
  tool?: string
  input?: Record<string, unknown>
  host?: string
  if?: string
  matcher?: string
  timeout?: number
  async?: boolean
  asyncRewake?: boolean
}
interface MinimalMatcher { matcher?: string; hooks: MinimalHookCmd[] }
interface MinimalSettings { hooks?: Record<string, MinimalMatcher[]> }

const USER_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json')

function readSettings(): MinimalSettings {
  const settings = readJsonObject(USER_SETTINGS)
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    throw new Error('Expected a hooks object in settings.json')
  }
  return settings
}

interface FlatHook {
  event: string
  matcherIdx: number
  matcher?: string
  handler: MinimalHookCmd
  source: { kind: string; pluginId?: string; manifestPath?: string; projectPath?: string }
}

function readHooksAtPath(filePath: string): Record<string, MinimalMatcher[]> | null {
  try {
    const parsed = readJsonObject(filePath) as MinimalSettings
    return parsed.hooks ?? null
  } catch {
    return null
  }
}

function loadEnabledPluginsHost(): Array<{ pluginId: string; installPath: string }> {
  try {
    const parsed = readJsonObject(installedPluginsFile())
    let enabledMap: Record<string, boolean> = {}
    try {
      enabledMap = readJsonObject(USER_SETTINGS).enabledPlugins ?? {}
    } catch { /* default to the manifest */ }
    const out: Array<{ pluginId: string; installPath: string }> = []
    for (const [key, entries] of Object.entries(parsed.plugins ?? {})) {
      if (enabledMap[key] === false) continue
      const entry = Array.isArray(entries) ? entries[0] : null
      if (!entry?.installPath) continue
      if (!Object.prototype.hasOwnProperty.call(enabledMap, key)) {
        const at = key.lastIndexOf('@')
        const name = at > 0 ? key.slice(0, at) : key
        const marketplace = at > 0 ? key.slice(at + 1) : ''
        if (readEffectivePluginManifestSync(entry.installPath, name, marketplace).defaultEnabled === false) continue
      }
      out.push({ pluginId: key, installPath: entry.installPath })
    }
    return out
  } catch {
    return []
  }
}

function readPluginHooksHost(installPath: string): Record<string, MinimalMatcher[]> | null {
  // 1. The manifest in any format (plugins/manifest-file.ts), then the standard paths.
  const manifest = findPluginManifest(installPath)?.file
  const manifests = [...(manifest ? [manifest] : []), path.join(installPath, 'plugin.json')]
  const refs: string[][] = []
  for (const file of [
    ...manifests,
    path.join(installPath, 'hooks.json'),
    path.join(installPath, '.claude-plugin', 'hooks.json'),
    path.join(installPath, 'hooks', 'hooks.json'),
  ]) {
    try {
      const { hooks } = readJsonObject(file)
      if (hooks && typeof hooks === 'object' && !Array.isArray(hooks) && Object.keys(hooks).length) return hooks
      // Preserve inline hooks' precedence over manifest file references.
      if (manifests.includes(file)) {
        if (typeof hooks === 'string') refs.push([hooks])
        else if (Array.isArray(hooks)) refs.push(hooks)
      }
    } catch { /* skip malformed manifests */ }
  }
  for (const group of refs) {
    const merged: Record<string, MinimalMatcher[]> = {}
    for (const ref of group) {
      if (typeof ref !== 'string') continue
      const hooks = readHooksAtPath(path.resolve(installPath, ref))
      for (const [event, matchers] of Object.entries(hooks ?? {})) {
        if (Array.isArray(matchers)) (merged[event] ??= []).push(...matchers)
      }
    }
    if (Object.keys(merged).length) return merged
  }
  return null
}

function mergeHooksOnHost(cwd?: string): { hooks: FlatHook[] } {
  const flat: FlatHook[] = []

  function pushAll(hooks: Record<string, MinimalMatcher[]>, source: FlatHook['source']): void {
    for (const [event, matchers] of Object.entries(hooks)) {
      if (!Array.isArray(matchers)) continue
      matchers.forEach((m, mi) => {
        if (!Array.isArray(m?.hooks)) return
        m.hooks.forEach(h => {
          flat.push({ event, matcherIdx: mi, matcher: m.matcher, handler: h, source })
        })
      })
    }
  }

  // 1. user-global
  const userHooks = readHooksAtPath(USER_SETTINGS)
  if (userHooks) pushAll(userHooks, { kind: 'user' })

  // 2. project
  if (cwd) {
    for (const file of ['settings.json', 'settings.local.json']) {
      const projectHooks = readHooksAtPath(path.join(cwd, '.claude', file))
      if (projectHooks) pushAll(projectHooks, { kind: 'project', projectPath: cwd })
    }
  }

  // 3. plugins
  for (const p of loadEnabledPluginsHost()) {
    const hooks = readPluginHooksHost(p.installPath)
    if (!hooks) continue
    const manifestPath = findPluginManifest(p.installPath)?.file ?? path.join(p.installPath, '.claude-plugin', 'plugin.json')
    pushAll(hooks, { kind: 'plugin', pluginId: p.pluginId, manifestPath })
  }

  return { hooks: flat }
}

/** A hooks route of the configured Bridge server, with its token, within 15 s by default. */
function bridgeCall<N extends HttpRouteName>(ctx: HooksIpcContext, name: N, ...args: RouteArgs<N>): Promise<HttpAnswer> {
  const cfg = ctx.configStore.get()
  if (!cfg?.serverUrl || !cfg?.token) throw new Error('Server URL or token not configured')
  const token = cfg.token
  return new BridgeHttp(bridgeHttpBase(cfg.serverUrl), undefined, { bearer: () => token, timeoutMs: 15_000 }).call(name, ...args)
}

function hookFailure(err: unknown) {
  return { ok: false, error: err instanceof Error ? err.message : String(err) }
}

export function registerHooksIPC(ctx: HooksIpcContext): void {
  const syncHookConfig = async (): Promise<void> => {
    const cfg = ctx.configStore.get()
    if (cfg?.serverUrl && cfg?.token) await refreshComponents(cfg.serverUrl, cfg.token)
  }
  // ── Read user-defined hooks straight from host settings.json. ──
  ipcMain.handle('hooks:list', async () => {
    const settings = readSettings()
    return { hooks: settings.hooks ?? {} }
  })

  // ── Merged view of user + project + plugins (with source labels). ──
  // We do the merge on the client-host side, reading host files directly. The
  // bridge container only sees synced copies of these files, and freshly
  // installed user-hooks haven't propagated there yet, so a server-side
  // merge would lag the host's true state.
  ipcMain.handle('hooks:list-all', async (_e: IpcMainInvokeEvent, cwd?: string) => {
    try {
      return mergeHooksOnHost(cwd)
    } catch {
      return { hooks: [] }
    }
  })

  // ── Library templates (static catalog from bridge). ──
  ipcMain.handle('hooks:get-library', async () => {
    const r = await bridgeCall(ctx, 'hooks.library')
    if (!r.ok) throw new Error('Could not load hook library data')
    return r.data
  })

  // ── Audit log — recent executions ──
  ipcMain.handle('hooks:get-log', async (_e: IpcMainInvokeEvent, limit: number = 200) => {
    const r = await bridgeCall(ctx, 'hooks.log', { query: { limit } })
    if (!r.ok) throw new Error('Could not load hook log data')
    return r.data
  })

  ipcMain.handle('hooks:clear-log', async () => {
    try {
      const response = await bridgeCall(ctx, 'hooks.log.clear')
      if (!response.ok) throw new Error('Bridge returned ' + response.status)
      return { ok: true }
    } catch (err) {
      return hookFailure(err)
    }
  })

  // ── Currently active in a session (registry). ──
  ipcMain.handle('hooks:active', async (_e, sessionId: string) => {
    const r = await bridgeCall(ctx, 'hooks.active', { params: { sessionId } })
    if (!r.ok) throw new Error('Could not load hook active data')
    return r.data
  })

  // ── Install a Library template into user settings.json ──
  ipcMain.handle('hooks:install-template', async (_e, templateId: string) => {
    try {
      let templates: Array<{ id: string; event: string; matcher?: string; handler: MinimalHookCmd }> = []
      try {
        const lib = await bridgeCall(ctx, 'hooks.library')
        if (lib.ok) templates = (lib.data as { templates?: typeof templates } | null)?.templates ?? []
      } catch { /* fall through — bridge may be temporarily down */ }
      if (templates.length === 0) {
        return { ok: false, error: 'Library is unreachable. Check bridge connection.' }
      }
      const tmpl = templates.find(t => t.id === templateId)
      if (!tmpl) return { ok: false, error: `Template "${templateId}" not found` }

      const settings = readSettings()
      settings.hooks = settings.hooks ?? {}
      settings.hooks[tmpl.event] = settings.hooks[tmpl.event] ?? []
      settings.hooks[tmpl.event]!.push({
        matcher: tmpl.matcher,
        hooks: [tmpl.handler],
      })
      writeJsonAtomic(USER_SETTINGS, settings)
      await syncHookConfig()
      return { ok: true, restartRequired: true }
    } catch (err) {
      return hookFailure(err)
    }
  })

  // ── Create a new hook in user settings (HookEditor "Save"). ──
  ipcMain.handle('hooks:save', async (_e, draft: HookDraft<MinimalHookCmd>) => {
    try {
      const settings = readSettings()
      settings.hooks = settings.hooks ?? {}
      editHook(settings.hooks, draft)
      writeJsonAtomic(USER_SETTINGS, settings)
      await syncHookConfig()
      return { ok: true, restartRequired: true }
    } catch (err) {
      return hookFailure(err)
    }
  })

  // ── Test a hook with a mock payload (HookEditor "Test"). ──
  // For type=command + host=local we execute directly via the VSIX host's
  // spawn (the server-side route requires a live PTY-session WS to dispatch
  // to, which doesn't exist when the user is just inspecting the Hooks
  // tab — would always fail with "No active client-host WS"). For other types
  // (server-only commands, http, prompt/agent) fall through to the server
  // which already knows how to handle them.
  ipcMain.handle('hooks:test', async (_e, draft: { event: string; matcher?: string; handler: MinimalHookCmd; mockPayload?: Record<string, unknown> }) => {
    try {
      const handler = draft?.handler
      const isLocalCommand = handler?.type === 'command' && (!handler.host || handler.host === 'auto' || handler.host === 'local')
      if (isLocalCommand && typeof handler.command === 'string' && handler.command.length > 0) {
        const { executeHook } = await import('../hooks/executor')
        const start = Date.now()
        const payload = { hook_event_name: draft.event, session_id: '__test__local__', ...(draft.mockPayload ?? {}) }
        const result = await executeHook({
          type: 'hook:execute',
          requestId: '__test__',
          sessionId: '__test__local__',
          hookId: '__test__',
          event: draft.event,
          command: handler.command, args: handler.args,
          shell: (handler as any).shell,
          payload,
          timeoutMs: (handler.timeout ?? 60) * 1000,
        })
        return {
          ok: true,
          effectiveHost: 'local',
          result: { ...result, durationMs: result.durationMs ?? (Date.now() - start) },
        }
      }
      // Fall through to server for non-local-command types.
      const r = await bridgeCall(ctx, 'hooks.test', {
        json: draft,
        timeoutMs: Math.min(2_147_483_647, Math.ceil((handler.timeout ?? 60) * 1000) + 5000),
      })
      if (!r.ok) {
        return { ok: false, error: `Bridge returned ${r.status}` }
      }
      return r.data
    } catch (err) {
      return hookFailure(err)
    }
  })

  // ── Plugin and project hook approval store. ──
  watchOpenedProjects(owner => { void requestProjectHookApproval(owner) })
  // Without an owner: every review that waits. With one: that review, also an answered one.
  ipcMain.handle('hooks:list-pending-plugin-approvals', (_e, owner?: string) =>
    owner ? hookApprovalOf(owner) : listPendingHookApprovals())

  ipcMain.handle('hooks:get-plugin-approval', async (_e, pluginId: string) => {
    try {
      const hashes = readJsonObject(bridgeStatePath('plugin-hook-approvals.json'))[pluginId]
      if (Array.isArray(hashes)) return { approved: true, hashes }
    } catch { /* unreadable: not approved */ }
    return { approved: false, hashes: [] }
  })

  ipcMain.handle('hooks:set-plugin-approval', async (_e, pluginId: string, hashes: string[], seen?: SeenReview) => {
    try {
      const approvalsFile = bridgeStatePath('plugin-hook-approvals.json')
      const reviewMarker = await getHookApprovalReviewMarker(pluginId, seen)
      const parsed = readJsonObject(approvalsFile)
      parsed[pluginId] = reviewedHashes(pluginId, parsed[pluginId], [...hashes, ...(reviewMarker ? [reviewMarker] : [])], seen)
      writeJsonAtomic(approvalsFile, parsed)
      announceHookReview(pluginId)
      // A previous upload can predate the review. Refresh both user and project snapshots.
      const cfg = ctx.configStore.get()
      if (!cfg?.serverUrl || !cfg.token) return { ok: true }
      const result = await trackHookUpload(forceSync(ctx))
      if (!result.ok) return { ok: false, error: 'Saved locally. ' + result.error }
      announceHookReview(pluginId) // the server's compatibility report has them now
      const { enabled, off } = homeSyncSettings()
      return { ok: true, restartRequired: enabled && !off.includes('plugins') }
    } catch (err) {
      return hookFailure(err)
    }
  })

  // ── Delete a hook by index (in user settings only). ──
  ipcMain.handle('hooks:delete', async (_e, event: string, matcherIdx: number, handlerIdx: number) => {
    try {
      const settings = readSettings()
      const matchers = settings.hooks?.[event]
      if (!Number.isInteger(matcherIdx) || !Number.isInteger(handlerIdx) || !matchers?.[matcherIdx]?.hooks[handlerIdx]) {
        throw new Error('Hook not found. Refresh the list before deleting.')
      }
      matchers[matcherIdx]!.hooks.splice(handlerIdx, 1)
      if (matchers[matcherIdx]!.hooks.length === 0) matchers.splice(matcherIdx, 1)
      if (matchers.length === 0) delete settings.hooks![event]
      writeJsonAtomic(USER_SETTINGS, settings)
      await syncHookConfig()
      return { ok: true, restartRequired: true }
    } catch (err) {
      return hookFailure(err)
    }
  })
}
