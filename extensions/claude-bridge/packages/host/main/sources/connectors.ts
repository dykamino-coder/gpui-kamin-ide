// The connectors of a source, in the form of Claude Code, for every chat and for one folder,
// what the person agreed to there about the connectors of projects, and the
// sign-ins that Bridge itself once kept in the credentials of Claude Code.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { resolveEnvVars } from '../mcp/discovery'
import { changeOwn, readOwn } from '../own-files'
import { field, isObject, objectOf, put, type Context, type Found, type Json } from './found'

export interface ConnectorFiles {
  settings: Json
  connectors: Json
  credentials: Json
  /** What else to know of a connector, by name. */
  notes?: ReadonlyMap<string, string[]>
}

type Translate = (name: string, server: Json) => { entry: Json; registration?: Json; notes: string[] }

/** Apply sources in order. A later definition replaces the entry and notes.
 *  A registration is updated only when one was supplied. */
export function connectorFiles(translate: Translate, sources: unknown[]): ConnectorFiles {
  const mcpServers: Json = {}
  const mcpOAuth: Json = {}
  const notes = new Map<string, string[]>()
  for (const source of sources) {
    for (const [name, server] of Object.entries(objectOf(source))) {
      if (!isObject(server)) continue
      const connector = translate(name, server)
      put(mcpServers, name, connector.entry)
      if (connector.registration) put(mcpOAuth, name, connector.registration)
      notes.set(name, connector.notes)
    }
  }
  return { settings: {}, connectors: { mcpServers }, credentials: { mcpOAuth }, notes }
}

/** Of a project: its own connectors aside, what was agreed to. */
const AGREED = ['enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers', 'hasTrustDialogAccepted'] as const
const AGREED_EVERYWHERE = AGREED.slice(0, 3)

const said = (value: unknown): boolean => Array.isArray(value) ? value.length > 0 : value === true
const pick = (from: Json, names: readonly string[]): Json =>
  Object.fromEntries(names.filter((name) => said(field(from, name))).map((name) => [name, field(from, name)]))

/** The object under a name, made when there is none. */
const inside = (parent: Json, name: string): Json => {
  const present = field(parent, name)
  if (isObject(present)) return present
  if (present !== undefined) throw new Error(`Expected an object for ${name} in mcp.json`)
  const made: Json = {}
  put(parent, name, made)
  return made
}

const address = (url: unknown): string => typeof url === 'string' ? resolveEnvVars(url).replace(/\/$/, '') : ''
/** The key Bridge gives a sign-in. Claude Code makes its own of the type and the
 *  headers too and looks for nothing else, so it never uses or renews these. */
const bridgeKey = (entry: Json): string =>
  `${entry.serverName}|${createHash('sha256').update(String(entry.serverUrl)).digest('hex').slice(0, 16)}`

interface SignIn { key: string; entry: Json; mine: boolean }
const signInsOf = (credentials: Json): SignIn[] => Object.entries(objectOf(credentials.mcpOAuth))
  .flatMap(([key, entry]) => isObject(entry) && entry.serverUrl ? [{ key, entry, mine: key === bridgeKey(entry) }] : [])
const signedIn = ({ entry }: SignIn): boolean => typeof entry.accessToken === 'string' && entry.accessToken !== ''

/** The client that was registered for a connector: some services let only known programs register. */
async function takeRegistration(url: string, signIns: SignIn[]) {
  const { entry } = signIns.find((signIn) => address(signIn.entry.serverUrl) === url && signIn.entry.clientId) ?? {}
  if (!entry) return
  await changeOwn('credentials', (own) => {
    const all = inside(own, 'mcpOAuth')
    if (Object.values(all).some((kept) => address(objectOf(kept).serverUrl) === url)) return false
    const { serverName, serverUrl, clientId, clientSecret, discoveryState } = entry
    put(all, bridgeKey(entry), { serverName, serverUrl, clientId, ...(clientSecret ? { clientSecret } : {}), ...(discoveryState ? { discoveryState } : {}) })
  })
}

function oneConnector({ mark, paths }: Context, signIns: SignIn[], name: string, entry: Json, folder?: string): Found {
  const serversIn = (own: Json): Json => folder === undefined ? inside(own, 'mcpServers') : inside(inside(inside(own, 'projects'), folder), 'mcpServers')
  const here = field(serversIn(structuredClone(readOwn('connectors'))), name)
  const url = address(entry.url)
  const signIn = url ? signIns.filter((one) => address(one.entry.serverUrl) === url && signedIn(one)) : []
  const runs = entry.url ?? [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter(Boolean).join(' ')
  return {
    kind: 'connector', id: folder === undefined ? name : `${folder}/${name}`, name,
    description: folder === undefined ? String(runs) : `${runs} — for ${path.basename(folder)}`,
    ...paths.ledInto(entry),
    off: entry.disabled === true || undefined,
    signInAgain: (signIn.length > 0 && !signIn.some(({ mine }) => mine)) || undefined,
    theirs: mark(entry),
    ours: here === undefined ? undefined : mark(here),
    async take() {
      const moved = paths.moved(entry)
      await changeOwn('connectors', (own) => put(serversIn(own), name, moved))
      if (url) await takeRegistration(url, signIns)
      return mark(moved)
    },
  }
}

function findSignIns({ mark }: Context, signIns: SignIn[], connectors: Found[], addressOf: Map<string, string>): Found[] {
  return signIns.filter((signIn) => signIn.mine && signedIn(signIn)).map(({ key, entry }) => {
    const here = field(objectOf(readOwn('credentials').mcpOAuth), key)
    const needs = connectors.filter(({ id }) => addressOf.get(id) === address(entry.serverUrl)).map(({ id }) => `connector/${id}`)
    return {
      kind: 'sign-in', id: key, name: String(entry.serverName), description: `Made in KBridge for ${entry.serverUrl}`, needs,
      theirs: mark(entry), ours: signedIn({ key, entry: objectOf(here), mine: true }) ? mark(here) : undefined,
      async take() {
        await changeOwn('credentials', (own) => put(inside(own, 'mcpOAuth'), key, entry))
        return mark(entry)
      },
    }
  })
}

function findAgreements({ mark }: Context, { settings, connectors }: ConnectorFiles): Found[] {
  const of = (user: Json, projects: unknown, only?: Json): Json => ({
    user: pick(user, AGREED_EVERYWHERE),
    projects: Object.fromEntries(Object.entries(objectOf(projects)).filter(([folder]) => !only || Object.hasOwn(only, folder))
      .map(([folder, project]) => [folder, pick(objectOf(project), AGREED)] as const).filter(([, agreed]) => Object.keys(agreed).length)),
  })
  const theirs = of(settings, connectors.projects)
  const folders = objectOf(theirs.projects)
  if (!Object.keys(folders).length && !Object.keys(objectOf(theirs.user)).length) return []
  const here = of(readOwn('settings'), readOwn('connectors').projects, folders)
  const none = mark(of({}, {}))
  return [{
    kind: 'setting', id: 'project-connectors', name: 'Agreements about connectors of projects',
    description: `What you allowed or refused in Claude Code, for ${Object.keys(folders).length} folders`,
    theirs: mark(theirs), ours: mark(here) === none ? undefined : mark(here),
    async take() {
      if (Object.keys(objectOf(theirs.user)).length) await changeOwn('settings', (own) => { Object.assign(own, theirs.user) })
      await changeOwn('connectors', (own) => {
        const projects = inside(own, 'projects')
        for (const [folder, agreed] of Object.entries(folders)) Object.assign(inside(projects, folder), agreed)
      })
      return mark(theirs)
    },
  }]
}

export function findConnectors(context: Context, files: ConnectorFiles): Found[] {
  const signIns = signInsOf(files.credentials)
  const addressOf = new Map<string, string>()
  const listed = (servers: unknown, folder?: string): Found[] => Object.entries(objectOf(servers)).flatMap(([name, entry]) => {
    if (!isObject(entry)) return []
    const found = oneConnector(context, signIns, name, entry, folder)
    addressOf.set(found.id, address(entry.url))
    return [{ ...found, notes: files.notes?.get(name) }]
  })
  const connectors = [
    ...listed(files.connectors.mcpServers),
    ...Object.entries(objectOf(files.connectors.projects)).flatMap(([folder, project]) => listed(objectOf(project).mcpServers, folder)),
  ]
  return [...connectors, ...findSignIns(context, signIns, connectors, addressOf), ...findAgreements(context, files)]
}
