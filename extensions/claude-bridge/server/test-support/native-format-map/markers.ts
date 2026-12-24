// Text markers: the tags an engine wraps around text it stores under the user
// role. The record types say nothing about them, so a client update could add one
// that the chat drew as the user's own words. Extracted from the installed client
// next to the record structure; every name needs a decision in data/markers.json.
import { createReadStream } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { clientVersion, type Config } from './inspect-client.js'
import { engines, hash, type Engine } from './model.js'

/** What a standalone envelope is in the chat (`conversationRecordKind`). */
export type MarkerKind = 'human' | 'teammate' | 'task' | 'system'
export interface EngineMarkers {
  version: string
  fingerprint: string
  /** Envelopes that reach a stored user record, and the row each one draws. */
  chat: Record<string, MarkerKind>
  /** Prompt parts, tool output and model syntax: never a record of their own. */
  modelOnly: string[]
  /** Markup of formats the client reads or highlights. */
  unrelated: string[]
}
export type MarkerMap = Record<Engine, EngineMarkers>

/** The Bridge's own envelopes in stored user text. */
const BRIDGE = ['plugin-monitor-notification', 'bridge-context', 'user-component']

const HTML = new Set(
  (
    'a abbr address article aside audio b base bdi bdo blockquote body br button canvas caption circle cite code col ' +
    'colgroup data datalist dd defs del desc details dfn dialog div dl dt ellipse em embed fieldset figcaption figure ' +
    'filter font footer form g h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li line ' +
    'link main map mark mask math menu meta meter nav noscript object ol optgroup option output p param path pattern ' +
    'picture polygon polyline pre progress q rect ruby s samp script section select slot small source span strong style ' +
    'sub sup svg symbol table tbody td template text textarea tfoot th thead time title tr track tspan u ul use var ' +
    'video wbr center strike tt big nobr'
  ).split(' '),
)
// A closing tag, an opening tag with an attribute (literal or in a pattern), and
// a pattern's list of tag names. Names assembled at run time leave none of these.
const CLOSING = /<\/([A-Za-z][\w-]{1,50})>/g
const ATTRIBUTE = /<([A-Za-z][\w-]{1,50})(?: |\\s[+*]?)[\w-]+=\\?["'$]/g
const LIST = /<(?:\\?\/)?\??\((?:\?:)?([A-Za-z][\w|-]{2,900})\)/g

export function extractMarkers(bytes: Uint8Array): string[] {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  const found = new Set<string>()
  for (const pattern of [CLOSING, ATTRIBUTE]) for (const match of text.matchAll(pattern)) found.add(match[1]!)
  for (const match of text.matchAll(LIST)) for (const name of match[1]!.split('|')) if (name) found.add(name)
  // A list entry that ends in a dash is a prefix (`bash-`), not a name.
  return [...found].filter((name) => /[A-Za-z0-9]$/.test(name) && !HTML.has(name.toLowerCase())).sort()
}

/** Tags that open a text the Bridge stores under the user role, for any engine.
 *  Only names leave this function. */
export async function observedMarkers(directory: string): Promise<string[]> {
  const found = new Set<string>()
  const read = (value: unknown): void => {
    if (typeof value === 'string') {
      const name = /^\s*(?:[^<\n]{0,80}\n)?<([A-Za-z][\w-]{1,50})[\s>]/.exec(value)?.[1]
      if (name && !HTML.has(name.toLowerCase())) found.add(name)
    } else if (Array.isArray(value)) for (const part of value) read((part as { text?: unknown } | null)?.text)
  }
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const lines = createInterface({ input: createReadStream(join(entry.parentPath, entry.name)), crlfDelay: Infinity })
    for await (const line of lines) {
      let row: { type?: string; message?: { content?: unknown }; attachment?: { prompt?: unknown } } | null
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (row?.type === 'user') read(row.message?.content)
      else if (row?.type === 'attachment') read(row.attachment?.prompt)
    }
  }
  return [...found].sort()
}

export function markerProblems(engine: Engine, names: readonly string[], map: EngineMarkers): string[] {
  const known = [...Object.keys(map.chat), ...map.modelOnly, ...map.unrelated]
  const decided = new Set(known)
  const present = new Set(names)
  return [
    ...names.filter((name) => !decided.has(name)).map((name) => `${engine}: marker <${name}> has no decision`),
    ...[...map.modelOnly, ...map.unrelated]
      .filter((name) => !present.has(name))
      .map((name) => `${engine}: marker <${name}> is gone from the client`),
    ...known
      .filter((name, at) => known.indexOf(name) !== at)
      .map((name) => `${engine}: marker <${name}> has two decisions`),
  ]
}

/** `markers`: compare the installed clients with the decisions, or record a new client. */
export async function runMarkers(config: Config, path: string, out?: string, journals?: string): Promise<string[]> {
  const map = JSON.parse(await readFile(path, 'utf8')) as MarkerMap
  const problems: string[] = []
  for (const engine of engines) {
    const bytes = await readFile(config.clients[engine].binary)
    const version = clientVersion(config, engine)
    const fingerprint = hash(bytes)
    const names = extractMarkers(bytes)
    if (version !== map[engine].version || fingerprint !== map[engine].fingerprint)
      problems.push(`${engine}: markers were reviewed for ${map[engine].version}, installed ${version}`)
    problems.push(...markerProblems(engine, names, map[engine]))
    if (out) {
      const present = new Set(names)
      const { chat, modelOnly, unrelated } = map[engine]
      map[engine] = {
        version,
        fingerprint,
        chat,
        modelOnly: modelOnly.filter((name) => present.has(name)),
        unrelated: unrelated.filter((name) => present.has(name)),
      }
    }
  }
  if (journals) {
    const decided = new Set([...BRIDGE, ...engines.flatMap((engine) => Object.keys(map[engine].chat))])
    for (const name of await observedMarkers(journals))
      if (!decided.has(name)) problems.push(`stored user text opens with <${name}>, which has no chat decision`)
  }
  if (out) await writeFile(out, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
  return problems
}
