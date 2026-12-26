// What the person reads before an agent's change is made: the facts of the very
// files that will be put in place, with a fingerprint of them. The change itself
// computes both again and stops when they are not what the person allowed.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionAction, ExtensionReview, ExtensionRun } from '@kamin/bridge-contracts/extension-review'
import type { ExtensionItem } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/types'
import { frontmatterFields } from '../frontmatter'
import { countPluginContents } from '../ipc/plugins/content-scan'
import { redactUrlsInText } from '../marketplace/url-auth'
import { declaredLanguageServers } from '../plugin-lsp-config'
import { declaredConnectors } from '../plugins/connector-declarations'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { monitorDeclarations } from '../plugins/monitors/declarations'
import { splitPluginId } from '../plugins/plugin-id'
import type { PluginCheck, PluginChange } from '../plugins/publish'

export interface Reviewed {
  review: ExtensionReview
  print: string
  /** An update that brings the files that are there already. */
  same: boolean
}
/** Answers when the person allowed the change, and throws when they did not. */
export type Approve = (review: ExtensionReview) => Promise<void>

const NAME = '[\\w-]*(?:token|secret|passw(?:or)?d|auth(?!or)|credentials?|key)'
/** A reference to a variable holds no secret and says where it comes from. */
const VALUE = '(?![-$])(?:"[^"]*"|\'[^\']*\'|\\S+)'
const FLAG = new RegExp(`((?:^|\\s)--?${NAME})(\\s+|=)${VALUE}`, 'gi')
const VARIABLE = new RegExp(`((?:^|\\s)${NAME})=${VALUE}`, 'gi')

/** The command as its files have it. The value that follows the name of a secret is not shown. */
export function shownCommand(command: string, args: readonly unknown[] = []): string {
  const text = [command, ...args.map((arg) => (/\s/.test(String(arg)) ? JSON.stringify(String(arg)) : String(arg)))].join(' ')
  return redactUrlsInText(text).replace(FLAG, '$1$2***').replace(VARIABLE, '$1=***').replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 ***')
}

function hookCommand(handler: Record<string, unknown>): string {
  if (typeof handler.command === 'string') return shownCommand(handler.command, Array.isArray(handler.args) ? handler.args : [])
  const text = handler.url ?? handler.prompt ?? handler.tool ?? ''
  return `${String(handler.type ?? 'hook')}: ${redactUrlsInText(String(text))}`
}

async function pluginRuns(root: string, name: string, manifest: Record<string, any>): Promise<ExtensionRun[]> {
  const runs: ExtensionRun[] = []
  for (const [event, groups] of Object.entries(collectPluginHooks(root, manifest)))
    for (const group of groups as Array<{ hooks?: Array<Record<string, unknown>> }>)
      for (const handler of Array.isArray(group?.hooks) ? group.hooks : []) runs.push({ kind: 'hook', name: event, command: hookCommand(handler) })
  for (const [server, { command, args, url }] of await declaredConnectors(root, name, manifest))
    runs.push({ kind: 'connector', name: server, command: command ? shownCommand(String(command), Array.isArray(args) ? args : []) : redactUrlsInText(String(url ?? '')) })
  for (const [server, { command, args }] of declaredLanguageServers(root, manifest))
    runs.push({ kind: 'language-server', name: server, command: shownCommand(String(command), Array.isArray(args) ? args : []) })
  for (const monitor of await monitorDeclarations(root, manifest)) runs.push({ kind: 'monitor', name: monitor.name, command: shownCommand(monitor.command) })
  return runs
}

/** Of the names and the bytes of every file. */
export async function treePrint(root: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (folder: string): Promise<void> => {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) { await walk(file); continue }
      const bytes = await fs.promises.readFile(file)
      hash.update(`${path.relative(root, file)}\0${bytes.length}\0`).update(bytes)
    }
  }
  await walk(root)
  return hash.digest('hex')
}

async function reviewPlugin(action: ExtensionAction, change: PluginChange, source: string | undefined): Promise<Reviewed> {
  const { data, key } = change
  const one = async (id: string) => {
    const { name, marketplace } = splitPluginId(id)
    const row = data.plugins[id]![0]!
    const root = row.installPath!
    const manifest = await readEffectivePluginManifest(root, name, marketplace, data.catalog)
    return {
      name, manifest, root, version: row.version, runs: await pluginRuns(root, name, manifest),
      // A copy that is installed already keeps its place as long as it is the same.
      print: data.isStaged(id) ? await treePrint(root) : root,
    }
  }
  const own = await one(key)
  const needed = change.dependencies.filter((id) => data.isStaged(id) || data.enabled[id] !== true)
  const others = await Promise.all(needed.map(async (id) => ({ id, ...(await one(id)) })))
  const declared = await data.catalog.entry(own.name, splitPluginId(key).marketplace)
  const before = data.before(key)
  const description = typeof own.manifest.description === 'string' ? own.manifest.description : undefined
  const removes = action === 'remove' || action === 'disable'
  const review: ExtensionReview = {
    action, kind: 'plugin', id: `plugin/${key}`, name: own.name, ...(description ? { description } : {}),
    ...(own.version ? { version: own.version } : {}), ...(data.isStaged(key) && before?.version ? { before: before.version } : {}),
    ...(source ? { source } : {}),
    holds: await countPluginContents(own.root, { declared: declared ?? null }), runs: own.runs,
    ...(others.length ? { also: others.map(({ id, version, runs }) => ({ id: `plugin/${id}`, ...(version ? { version } : {}), runs })) } : {}),
    ...(!removes && [own, ...others].some(({ runs }) => runs.some(({ kind }) => kind === 'hook'))
      ? { notes: ['Its hooks do not run until you review them, which KBridge asks for next.'] } : {}),
  }
  const there = action === 'update' && before?.installPath && fs.existsSync(before.installPath) ? await treePrint(before.installPath) : undefined
  return { review, print: [own, ...others].map(({ print }) => print).join(), same: there !== undefined && there === own.print }
}

const STOP = new Error('Only looked at')

/** Goes through the change up to the point where it would be made. Nothing: there is nothing to change. */
export async function look(action: ExtensionAction, source: string | undefined, run: (check: PluginCheck) => Promise<unknown>): Promise<Reviewed | undefined> {
  let seen: Reviewed | undefined
  try {
    await run(async (change) => { seen = await reviewPlugin(action, change, source); throw STOP })
  } catch (error) {
    if (error !== STOP) throw error
  }
  return seen
}

/** Stops the change when it is not the one that was shown. */
export const asShown = (shown: Reviewed): PluginCheck => async (change) => {
  const now = await reviewPlugin(shown.review.action, change, shown.review.source)
  if (now.print !== shown.print || JSON.stringify(now.review) !== JSON.stringify(shown.review)) {
    throw new Error('It is no longer what the user was shown. Nothing was changed. Ask again.')
  }
}

/** A skill as a folder that is not in its place yet. */
export async function reviewSkill(folder: string, name: string, id: string, source: string, replaces: boolean): Promise<ExtensionReview> {
  const file = (await fs.promises.readdir(folder)).find((one) => /^skill\.md$/i.test(one))
  const text = file ? await fs.promises.readFile(path.join(folder, file), 'utf8') : ''
  const files = (await fs.promises.readdir(folder, { withFileTypes: true, recursive: true })).filter((entry) => entry.isFile()).length
  const description = frontmatterFields(text).text('description')
  return {
    action: 'install', kind: 'skill', id, name, ...(description ? { description } : {}), source, runs: [],
    notes: [
      `The skill has ${files} file${files === 1 ? '' : 's'}. The agents can read them and run its scripts.`,
      ...(replaces ? ['It takes the place of the one you have, with all its files.'] : []),
    ],
  }
}

/** Something that is there and is no plugin. `server`: of a connector. */
export function reviewItem(action: ExtensionAction, item: ExtensionItem, server?: Partial<ExternalMcpServerConfig>): ExtensionReview {
  const command = server?.command ? shownCommand(server.command, server.args) : redactUrlsInText(server?.url ?? '')
  return {
    action, kind: item.kind, id: item.id, name: item.name, ...(item.description ? { description: item.description } : {}),
    runs: command ? [{ kind: 'connector', name: item.name, command }] : [],
    ...(action === 'remove' ? { notes: [item.kind === 'connector' ? 'Its settings are deleted.' : 'Its files are deleted.'] } : {}),
  }
}
