import { selectedScope, type HookScope } from './hook-scope'
import crypto from 'crypto'
import fs from 'fs'
import { toolsForRoute } from '@kamin/bridge-contracts/client-tools'
import { bridgeStatePath } from '../bridge-state'
import { changeJsonAtomic } from '../json-settings'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { collectPluginHooks, type HookSettings } from '../plugins/hook-declarations'

export function hashPluginHook(event: string, matcher: string | undefined, handler: unknown, scope?: HookScope, engines?: string[]): string {
  return crypto.createHash('sha256').update(JSON.stringify({ event, matcher, handler, revision: scope?.revision, engines })).digest('hex').slice(0, 16)
}

/** Hashes the person's reviews of this owner allowed; undefined: never reviewed. */
export function approvedHashes(owner: string): string[] | undefined {
  try {
    const store = JSON.parse(fs.readFileSync(bridgeStatePath('plugin-hook-approvals.json'), 'utf-8'))
    const hashes = Object.prototype.hasOwnProperty.call(store, owner) ? store[owner] : undefined
    return Array.isArray(hashes) ? hashes : undefined
  } catch {
    return undefined // no approval store
  }
}

/** The review ends with the plugin: installed again, it asks again. */
export async function forgetApprovals(owners: readonly string[]): Promise<void> {
  try {
    const file = bridgeStatePath('plugin-hook-approvals.json')
    await changeJsonAtomic(file, store => {
      const known = owners.filter((owner) => Object.hasOwn(store, owner))
      for (const owner of known) delete store[owner]
      return known.length > 0
    })
  } catch (error) {
    console.warn('[hooks] the review of a removed plugin was not forgotten:', error)
  }
}

export function filterApprovedHooks(pluginId: string, hooks: HookSettings, scope?: HookScope): HookSettings {
  const approved = new Set(approvedHashes(pluginId))
  if (!approved.size) return {}

  const published = new Set<string>()
  const out: HookSettings = {}
  for (const [event, rawMatchers] of Object.entries(hooks)) {
    if (!Array.isArray(rawMatchers)) continue
    const kept: unknown[] = []
    for (const rawMatcher of rawMatchers) {
      if (!rawMatcher || typeof rawMatcher !== 'object') continue
      const matcher = rawMatcher as { matcher?: string; engines?: string[]; hooks?: unknown[] }
      if (!Array.isArray(matcher.hooks)) continue
      const handlers = matcher.hooks.filter(handler => {
        const hash = hashPluginHook(event, matcher.matcher, handler, scope, matcher.engines)
        if (published.has(hash) || !approved.has(hash)) return false
        published.add(hash)
        return true
      })
      if (handlers.length > 0) kept.push({ ...matcher, hooks: handlers })
    }
    if (kept.length > 0) out[event] = kept
  }
  return out
}

export async function approvedPluginHooks(plugin: { key: string; installPath: string }, hooks: HookSettings, cwd?: string): Promise<HookSettings> {
  if (!Object.keys(hooks).length) return {}
  const scope = await selectedScope(plugin.key, plugin.installPath, cwd)
  return scope ? filterApprovedHooks(plugin.key, hooks, scope) : {}
}

/** Complete effective plugin tool-hook declarations for one trusted tab root. */
export async function scopedToolHookPlugins(cwd?: string) {
  const installed = await listEnabledInstalledPlugins({ cwd })
  return Promise.all(
    installed.map(async (plugin) => {
      const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
      const hooks = rewritePluginMcpMatchers(
        plugin.name,
        await approvedPluginHooks(plugin, collectPluginHooks(plugin.installPath, manifest), cwd),
      )
      return { id: plugin.key, sourceRoot: plugin.installPath, hooks }
    }),
  )
}

// Leave native names intact for server-side matching and native payloads.
const bridgeOnlyMatcher = new RegExp("\\b(" + toolsForRoute('bridge').join('|') + ")\\b", 'g')

export function rewritePluginMcpMatchers(pluginName: string, hooks: HookSettings): HookSettings {
  const pluginPart = pluginName.replace(/[^a-zA-Z0-9_-]/g, '_')
  const officialPrefix = `mcp__plugin_${pluginPart}_`
  const bridgePrefix = `mcp__user-tools__plugin_${pluginPart}_`
  const out: HookSettings = {}
  for (const [event, rawMatchers] of Object.entries(hooks)) {
    if (!Array.isArray(rawMatchers)) continue
    out[event] = rawMatchers.map((raw) => {
      if (!raw || typeof raw !== 'object') return raw
      const matcher = raw as { matcher?: unknown; hooks?: unknown[] }
      const rewrittenHandlers = Array.isArray(matcher.hooks)
        ? matcher.hooks.map((handler) => {
            if (!handler || typeof handler !== 'object') return handler
            const h = handler as Record<string, unknown>
            if (h.type !== 'mcp_tool' || typeof h.server !== 'string' || typeof h.tool !== 'string') return h
            const rawServer = h.server.trim()
            const officialServerPrefix = `plugin:${pluginName}:`
            const serverKey = rawServer.startsWith(officialServerPrefix)
              ? rawServer.slice(officialServerPrefix.length)
              : rawServer
            const serverPart = serverKey.replace(/[^a-zA-Z0-9_-]/g, '_') || 'server'
            return { ...h, server: 'user-tools', tool: `plugin_${pluginPart}_${serverPart}__${h.tool}` }
          })
        : matcher.hooks
      return {
        ...matcher,
        ...(typeof matcher.matcher === 'string'
          ? {
              matcher: matcher.matcher
                .split(officialPrefix)
                .join(bridgePrefix)
                .replace(bridgeOnlyMatcher, 'mcp__user-tools__$1'),
            }
          : {}),
        ...(rewrittenHandlers ? { hooks: rewrittenHandlers } : {}),
      }
    })
  }
  return out
}
