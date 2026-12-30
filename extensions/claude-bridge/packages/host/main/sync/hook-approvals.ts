// Hooks that run commands on this machine without being written by its owner: a
// plugin's and a project's. They run only once the person has allowed them, one
// by one; a hook that changed asks again. The owner is a plugin id or, for a
// project, `project:<folder>` (project-hooks.ts).
import { reviewKey } from '@kamin/bridge-contracts/program-question'
import crypto from 'crypto'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { livePages } from '../live-pages'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import type { PluginCatalog } from '../plugins/catalog'
import { pluginStateChanged } from '../plugins/plugin-state'
import { collectPluginHooks, type HookSettings } from '../plugins/hook-declarations'
import { hookCopies, hookScope, type HookScope } from './hook-scope'
import { approvedHashes, hashPluginHook } from './plugin-hooks'
import { openedProjects, projectHookOwner, projectOfOwner, readProjectHooks } from './project-hooks'

export interface PendingPluginHookApproval {
  pluginId: string
  hooks: Array<{ event: string; matcher?: string; handler: any; hash: string; installation?: string; engines?: string[] }>
  approvedHashes: string[]
  /** The person put this review off: no page opens it by itself in this run. */
  later?: boolean
}

/** The hooks of the reviews that were put off, by owner. */
const putOffReviews = new Map<string, string>()

function hookReviewMarker(hashes: string[]): string {
  const digest = crypto.createHash('sha256').update([...hashes].sort().join(','), 'utf-8').digest('hex').slice(0, 16)
  return `reviewed:${digest}`
}

async function pluginHooks(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<HookSettings> {
  const at = pluginId.lastIndexOf('@')
  const manifest = await readEffectivePluginManifest(pluginRoot, pluginId.slice(0, at), pluginId.slice(at + 1), catalog)
  return collectPluginHooks(pluginRoot, manifest)
}

function entries(hooks: HookSettings, scope?: HookScope): PendingPluginHookApproval['hooks'] {
  const flat: PendingPluginHookApproval['hooks'] = []
  for (const [event, matchers] of Object.entries(hooks)) {
    if (!Array.isArray(matchers)) continue
    for (const m of matchers as Array<{ matcher?: string; hooks: unknown[]; engines?: string[] }>) {
      if (!Array.isArray(m?.hooks)) continue
      for (const handler of m.hooks) {
        const hash = hashPluginHook(event, m.matcher, handler, scope, m.engines)
        flat.push({ event, matcher: m.matcher, handler, hash, installation: scope?.installation, engines: m.engines })
      }
    }
  }
  return flat
}

async function pluginApproval(id: string, folder: string, catalog?: PluginCatalog) {
  const groups = await Promise.all(hookCopies(id, folder).map(async row => {
    const root = row.installPath!
    const hooks = await pluginHooks(id, root, catalog)
    if (!Object.keys(hooks).length) return []
    return entries(hooks, await hookScope(row))
  }))
  return approvalEntries(id, groups.flat())
}

function approvalEntries(pluginId: string, rows: PendingPluginHookApproval['hooks']): PendingPluginHookApproval {
  const flat = [...new Map(rows.map(row => [row.hash, row])).values()]
  const approved = approvedHashes(pluginId) ?? []
  const later = putOffReviews.get(pluginId) === reviewKey({ hooks: flat.map(hook => hook.hash), approved })
  return { pluginId, hooks: flat, approvedHashes: approved, ...(later ? { later } : {}) }
}

/** What the owner's hooks are now; null: no such plugin. */
async function currentApproval(owner: string): Promise<PendingPluginHookApproval | null> {
  const projectPath = projectOfOwner(owner)
  if (projectPath !== null) return approvalEntries(projectHookOwner(projectPath), entries(await readProjectHooks(projectPath)))
  const plugin = (await listEnabledInstalledPlugins()).find(candidate => candidate.key === owner)
  return plugin ? pluginApproval(owner, plugin.installPath) : null
}

function waiting(approval: PendingPluginHookApproval): PendingPluginHookApproval | null {
  const approved = new Set(approval.approvedHashes)
  const marker = hookReviewMarker(approval.hooks.map(hook => hook.hash))
  if (approval.hooks.length === 0 || approved.has(marker) || approval.hooks.every(hook => approved.has(hook.hash))) return null
  return approval
}

export async function getPendingHookApproval(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<PendingPluginHookApproval | null> {
  return waiting(await pluginApproval(pluginId, pluginRoot, catalog))
}

/** What a review showed when its button was pressed. */
export interface SeenReview { hooks?: string[]; approved: string[]; program?: boolean }

function assertSeen(pluginId: string, seen: readonly string[], now: readonly string[]): void {
  const [a, b] = [new Set(seen), new Set(now)]
  if (a.size === b.size && [...a].every(hash => b.has(hash))) return
  throw new Error(`The hook review of ${pluginId} changed after it was opened. Nothing was saved.`)
}

export async function getHookApprovalReviewMarker(pluginId: string, seen?: SeenReview, selected: string[] = []): Promise<string | null> {
  const approval = await currentApproval(pluginId)
  const hooks = approval?.hooks.map(hook => hook.hash) ?? []
  if (seen?.hooks) assertSeen(pluginId, seen.hooks, hooks)
  if (selected.some(hash => !hooks.includes(hash))) throw new Error('This command was not in the current review.')
  return approval ? hookReviewMarker(hooks) : null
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
  const pending = await Promise.all([
    ...(await listEnabledInstalledPlugins()).map(plugin => getPendingHookApproval(plugin.key, plugin.installPath)),
    ...[...openedProjects].map(async owner => waiting((await currentApproval(owner))!)),
  ])
  return pending.filter((entry): entry is PendingPluginHookApproval => entry !== null)
}

/** One owner's review by name, answered or not: a decision can be changed. */
export async function hookApprovalOf(owner: string): Promise<PendingPluginHookApproval[]> {
  const approval = await currentApproval(owner)
  return approval?.hooks.length ? [approval] : []
}

/** The hooks last asked about, by project. */
const askedAbout = new Map<string, string>()

/** A project was published, which happens often: asks about the hooks that wait
 *  for a review once, and again only when they are others. A page opened later
 *  reads what waits by itself. */
export async function requestProjectHookApproval(owner: string): Promise<void> {
  const approval = await currentApproval(owner)
  if (!approval || !waiting(approval)) return
  const marker = hookReviewMarker(approval.hooks.map(hook => hook.hash))
  if (askedAbout.get(owner) === marker) return
  askedAbout.set(owner, marker)
  pluginStateChanged('changed') // the compatibility report names what waits
  announceWaiting(approval)
}

function announceWaiting(pending: PendingPluginHookApproval): void {
  for (const page of livePages()) emitPageEvent(page, 'plugin-hooks:awaiting-approval', pending)
}

export async function requestHookApproval(pluginId: string, pluginRoot: string, catalog?: PluginCatalog): Promise<void> {
  const pending = await getPendingHookApproval(pluginId, pluginRoot, catalog)
  if (pending && !pending.later) announceWaiting(pending)
}

/** "Not now" holds for every page, until the program starts anew or the hooks are others. */
export function putOffHookReview(owner: string, hashes: string[], approved = approvedHashes(owner) ?? []): void {
  putOffReviews.set(owner, reviewKey({ hooks: hashes, approved }))
}

/** Every page drops this plugin's open review and re-reads what it shows of it. */
export function announceHookReview(pluginId: string): void {
  pluginStateChanged('changed')
  for (const page of livePages()) emitPageEvent(page, 'plugin-hooks:reviewed', pluginId)
}
