// IPC handlers: install / uninstall / install-from-local-folder.
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import { ipcMain, BrowserWindow, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { publishPlugin, type PluginInstall, type PluginPublication } from '../../plugins/publish'
import { enabledDependants, assertCanEnablePlugins, resolveDependencyClosure } from '../../plugins/dependencies'
import type { PluginCatalog } from '../../plugins/catalog'
import { changePlugins, type PluginRegistry } from '../../plugins/registry'
import fs from 'fs'
import { bridgeStatePath } from '../../bridge-state'
import { collectPluginHooks, hashPluginHook } from '../../sync/plugin-snapshot'
import {
  listEnabledInstalledPlugins,
  readEffectivePluginManifest,
} from '../../plugin-helpers'
import crypto from 'crypto'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

export interface PendingPluginHookApproval {
  pluginId: string
  hooks: Array<{ event: string; matcher?: string; handler: any; hash: string }>
  approvedHashes: string[]
}

function hookReviewMarker(hashes: string[]): string {
  const digest = crypto.createHash('sha256').update([...hashes].sort().join(','), 'utf-8').digest('hex').slice(0, 16)
  return `reviewed:${digest}`
}

async function collectHookApprovalEntries(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<PendingPluginHookApproval> {
  const at = pluginId.lastIndexOf('@')
  const manifest = await readEffectivePluginManifest(pluginRoot, pluginId.slice(0, at), pluginId.slice(at + 1), catalog)
  const hooks = await collectPluginHooks(pluginRoot, manifest)
  const flat: PendingPluginHookApproval['hooks'] = []
  for (const [event, matchers] of Object.entries(hooks)) {
    if (!Array.isArray(matchers)) continue
    for (const m of matchers as Array<{ matcher?: string; hooks: any[] }>) {
      for (const handler of m.hooks ?? []) {
        flat.push({ event, matcher: m.matcher, handler, hash: hashPluginHook(event, m.matcher, handler) })
      }
    }
  }
  let approvedHashes: string[] = []
  try {
    const approvalFile = bridgeStatePath('plugin-hook-approvals.json')
    approvedHashes = JSON.parse(fs.readFileSync(approvalFile, 'utf-8'))?.[pluginId] ?? []
  } catch {}
  return { pluginId, hooks: flat, approvedHashes }
}

export async function getPendingHookApproval(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<PendingPluginHookApproval | null> {
  const approval = await collectHookApprovalEntries(pluginId, pluginRoot, catalog)
  const approved = new Set(approval.approvedHashes)
  const marker = hookReviewMarker(approval.hooks.map(hook => hook.hash))
  if (approval.hooks.length === 0 || approved.has(marker) || approval.hooks.every(hook => approved.has(hook.hash))) return null
  return approval
}

/** What a review showed when its button was pressed. */
export interface SeenReview { hooks?: string[]; approved: string[] }

function assertSeen(pluginId: string, seen: readonly string[], now: readonly string[]): void {
  const [a, b] = [new Set(seen), new Set(now)]
  if (a.size === b.size && [...a].every(hash => b.has(hash))) return
  throw new Error(`The hook review of ${pluginId} changed after it was opened. Nothing was saved.`)
}

export async function getHookApprovalReviewMarker(pluginId: string, seen?: SeenReview): Promise<string | null> {
  const plugin = (await listEnabledInstalledPlugins()).find(candidate => candidate.key === pluginId)
  const hooks = plugin ? (await collectHookApprovalEntries(pluginId, plugin.installPath)).hooks.map(hook => hook.hash) : []
  if (seen?.hooks) assertSeen(pluginId, seen.hooks, hooks)
  return plugin ? hookReviewMarker(hooks) : null
}

/** The record to store. Read, check and write happen in one step of the host, so
 *  an answer given meanwhile in another page is never overwritten. */
export function reviewedHashes(pluginId: string, stored: unknown, hashes: string[], seen?: SeenReview): string[] {
  if (seen) assertSeen(pluginId, seen.approved, Array.isArray(stored) ? stored : [])
  return [...new Set(hashes)]
}

const uploads = new Set<Promise<unknown>>()

/** Reviewed hooks going to the server: until then they neither wait nor are known there. */
export async function trackHookUpload<T>(upload: Promise<T>): Promise<T> {
  uploads.add(upload)
  try { return await upload } finally { uploads.delete(upload) }
}

/** `uploaded`: answers once the reviews saved so far have reached the server, or failed to. */
export async function listPendingHookApprovals(uploaded = false): Promise<PendingPluginHookApproval[]> {
  if (uploaded) await Promise.allSettled(uploads)
  const pending = await Promise.all((await listEnabledInstalledPlugins())
    .map(plugin => getPendingHookApproval(plugin.key, plugin.installPath)))
  return pending.filter((entry): entry is PendingPluginHookApproval => entry !== null)
}

export async function requestHookApproval(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<void> {
  const pending = await getPendingHookApproval(pluginId, pluginRoot, catalog)
  if (!pending) return
  for (const page of livePages()) emitPageEvent(page, 'plugin-hooks:awaiting-approval', pending)
}

/** Every page drops this plugin's open review and re-reads what it shows of it. */
export function announceHookReview(pluginId: string): void {
  for (const page of livePages()) emitPageEvent(page, 'plugin-hooks:reviewed', pluginId)
}

// Chat and Customize can belong to different BridgeHost sinks. Registration
// order must not decide which approval UI receives an event.
const livePages = () => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed()).map(win => win.webContents)

async function requestDependencyHookApprovals(data: PluginRegistry, dependencyIds: readonly string[]): Promise<void> {
  for (const dependencyId of dependencyIds) {
    const root = data?.plugins?.[dependencyId]?.[0]?.installPath
    if (typeof root === 'string') {
      try { await requestHookApproval(dependencyId, root, data.catalog) } catch { /* approval remains discoverable from the modal scan */ }
    }
  }
}

export async function reviewPublication(result: PluginPublication): Promise<void> {
  const { data, dependencies, cacheDir, key } = result
  try { await requestHookApproval(key, cacheDir, data.catalog) } catch { /* retried by the pending approval scan */ }
  await requestDependencyHookApprovals(data, dependencies)
}

export async function installPluginCache(input: Omit<PluginInstall, 'update'>) {
  const result = await publishPlugin(input)
  if (!result) throw new Error('Plugin installation did not publish a cache')
  await reviewPublication(result)
  return result
}

export function registerInstallHandlers(reloadMcp: () => Promise<void>): void {
  ipcMain.handle('plugins:install', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string, pluginPath: string) => {
    const { key, cacheDir, version } = await installPluginCache({ name: pluginName, marketplace, source: pluginPath })
    // Pick up plugin-declared MCP servers immediately without restart.
    await reloadMcp()
    // Fire bridge-emit event so user-registered hooks can react to the install.
    try {
      const { emitBridgeHookEvent } = await import('../../hooks/emit-bridge-event')
      emitBridgeHookEvent('PluginInstalled', { pluginId: key, version, installPath: cacheDir })
    } catch { /* ignore */ }
  })

  ipcMain.handle('plugins:install-local', async () => {
    const { dialog } = await import('@kaminide/host-compat')
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select plugin folder',
    })
    if (result.canceled || result.filePaths.length === 0) return null

    const marketplace = 'local'
    const { pluginName, version, cacheDir } = await installPluginCache({ marketplace, source: result.filePaths[0] })
    await reloadMcp()

    return { name: pluginName, marketplace, version, installPath: cacheDir }
  })

  ipcMain.handle('plugins:uninstall', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    await changePlugins(async data => {
      const key = pluginName + '@' + marketplace
      const dependants = enabledDependants(data, key)
      if (dependants.length) throw new Error('Cannot uninstall ' + key + '; required by enabled plugin(s): ' + dependants.join(', '))
      await data.uninstall(pluginName, marketplace)
    })
    // Drop plugin-sourced MCP entries immediately after uninstall.
    await reloadMcp()
    try {
      const { emitBridgeHookEvent } = await import('../../hooks/emit-bridge-event')
      emitBridgeHookEvent('PluginUninstalled', { pluginId: `${pluginName}@${marketplace}` })
    } catch { /* ignore */ }
  })

  ipcMain.handle('plugins:set-enabled', async (_event: IpcMainInvokeEvent, pluginId: string, enabled: boolean) => {
    if (typeof pluginId !== 'string' || !pluginId.includes('@') || typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid plugin id or enabled state' }
    }
    const result = await changePlugins(async data => {
      if (!data.plugins[pluginId]) return { error: 'Plugin ' + pluginId + ' is not installed' }
      const dependencies = enabled ? resolveDependencyClosure(data, pluginId) : []
      if (enabled) {
        try {
          await assertCanEnablePlugins(data, [...dependencies, pluginId])
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) }
        }
      } else {
        const dependants = enabledDependants(data, pluginId)
        if (dependants.length) return { error: 'Required by enabled plugin(s): ' + dependants.join(', ') }
      }
      data.commit({ dependencies, key: pluginId, enabled })
      return { data, dependencies }
    })
    if (!result.data) return { ok: false, error: result.error }
    if (enabled) {
      await requestDependencyHookApprovals(result.data, result.dependencies)
      const root = result.data.plugins[pluginId]?.[0]?.installPath
      if (typeof root === 'string') await requestHookApproval(pluginId, root, result.data.catalog)
    }
    await reloadMcp()
    return { ok: true, restartRequired: true }
  })
}
