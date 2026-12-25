import crypto from 'crypto'
import fs from 'fs'
import { toolsForRoute } from '@kamin/bridge-contracts/client-tools'
import { bridgeStatePath } from '../bridge-state'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { readText, safeResolve } from './plugin-files'

export type HookSettings = Record<string, unknown[]>

function mergeHooks(target: HookSettings, source: unknown): void {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return
  const obj = source as Record<string, unknown>
  const hooks =
    obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)
      ? (obj.hooks as Record<string, unknown>)
      : obj
  for (const [event, matchers] of Object.entries(hooks)) {
    if (!Array.isArray(matchers)) continue
    target[event] = [...(target[event] ?? []), ...matchers]
  }
}

async function readHookFile(filePath: string): Promise<unknown> {
  const raw = await readText(filePath)
  if (raw === undefined) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function collectPluginHooks(pluginRoot: string, manifest: Record<string, unknown>): Promise<HookSettings> {
  const out: HookSettings = {}
  const seen = new Set<string>()
  const addPath = async (ref: string): Promise<void> => {
    const filePath = safeResolve(pluginRoot, ref)
    if (!filePath || seen.has(filePath)) return
    seen.add(filePath)
    mergeHooks(out, await readHookFile(filePath))
  }

  // Canonical current path plus legacy paths supported by older bridge builds.
  await addPath('hooks/hooks.json')
  await addPath('hooks.json')
  await addPath('.claude-plugin/hooks.json')

  const spec = manifest.hooks
  if (typeof spec === 'string') await addPath(spec)
  else if (Array.isArray(spec)) {
    for (const item of spec) {
      if (typeof item === 'string') await addPath(item)
      else mergeHooks(out, item)
    }
  } else {
    mergeHooks(out, spec)
  }
  return out
}

export function hashPluginHook(event: string, matcher: string | undefined, handler: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify({ event, matcher, handler })).digest('hex').slice(0, 16)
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

export function filterApprovedHooks(pluginId: string, hooks: HookSettings): HookSettings {
  const approved = new Set(approvedHashes(pluginId))
  if (!approved.size) return {}

  const out: HookSettings = {}
  for (const [event, rawMatchers] of Object.entries(hooks)) {
    if (!Array.isArray(rawMatchers)) continue
    const kept: unknown[] = []
    for (const rawMatcher of rawMatchers) {
      if (!rawMatcher || typeof rawMatcher !== 'object') continue
      const matcher = rawMatcher as { matcher?: string; hooks?: unknown[] }
      const handlers = (matcher.hooks ?? []).filter((handler) =>
        approved.has(hashPluginHook(event, matcher.matcher, handler)),
      )
      if (handlers.length > 0) kept.push({ ...matcher, hooks: handlers })
    }
    if (kept.length > 0) out[event] = kept
  }
  return out
}

/** Complete effective plugin tool-hook declarations for one trusted tab root. */
export async function scopedToolHookPlugins(cwd?: string) {
  const installed = await listEnabledInstalledPlugins({ cwd })
  return Promise.all(
    installed.map(async (plugin) => {
      const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
      const hooks = rewritePluginMcpMatchers(
        plugin.name,
        filterApprovedHooks(plugin.key, await collectPluginHooks(plugin.installPath, manifest)),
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
