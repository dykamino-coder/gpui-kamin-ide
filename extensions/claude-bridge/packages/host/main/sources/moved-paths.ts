// Paths into the folders of another program inside a hook, a connector or a status
// line. One of a thing that is now in Bridge's folder leads there; any other
// stays: the script of a hook may lie outside of everything Bridge brings.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SourceItemKind } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome } from '../bridge-home'
import { isRecord } from '@kamin/bridge-contracts/is-record'

/** A folder of another program, and what lies in the folders below it. Such a
 *  thing has the same place in the folder of Bridge. */
export interface SourceFolder { root: string; kinds: Readonly<Record<string, SourceItemKind>> }

export interface SourcePaths {
  /** The things a value leads into, by key, and whether it leads to anything else there. */
  ledInto(value: unknown): { needs: string[]; leadsBack?: boolean }
  /** Whether a file names one of the folders. */
  namedIn(content: Buffer): boolean
  /** The value with every path to a brought thing led to Bridge's folder. */
  moved<T>(value: T): T
  planned<T>(value: T): T
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A folder, most often the home one, as people and programs write it, with either separator, also a doubled one. */
function homes(folder: string): string {
  const parts = folder.split(/[\\/]+/)
  const below = (from: string, rest: string[]) => [from, ...rest.map(escaped)].join('[\\\\/]+')
  const drive = /^([a-z]):$/i.exec(parts[0]!)
  const inHome = path.relative(os.homedir(), folder)
  const names = inHome.split(path.sep)[0] === '..' || path.isAbsolute(inHome) ? [] : ['~', ...['HOME', 'USERPROFILE'].flatMap((name) => [`$${name}`, `\${${name}}`, `%${name}%`, `$env:${name}`, `\${env:${name}}`])]
  return [below(escaped(parts[0]!), parts.slice(1)), ...(drive ? [below(`(?:/mnt)?/${drive[1]}`, parts.slice(1))] : []), ...names.map((name) => below(escaped(name), inHome ? inHome.split(path.sep) : []))].join('|')
}
/** `[whole match, home, a quote that ends after it, separator]` */
const mentions = (text: string, root: string) =>
  text.matchAll(new RegExp(`(?<![\\w.~$%-])(${homes(path.dirname(root))})(["']?)([\\\\/]+)${escaped(path.basename(root))}(?![\\w-]|\\.\\w)`, process.platform === 'win32' ? 'gi' : 'g'))

interface Place {
  start: number
  /** Where the name of the folder begins, and where the path ends. */
  name: number
  end: number
  home: string
  quote: string
  /** `['skills', 'review', 'run.sh']`; missing: it leads to nothing in `there` that can be brought. */
  parts?: string[]
}

/** Every path into the folder. Without quotes a path with a space in it has no
 *  clear end: the longest one that is in `there` is taken. */
function* placesIn(text: string, { root, kinds }: SourceFolder, there: string): Generator<Place> {
  const name = path.basename(root)
  if (!text.includes(name)) return
  for (const match of mentions(text, root)) {
    const from = match.index + match[0].length
    const tail = text.slice(from)
    const place = { start: match.index, name: from - name.length, home: match[1]!, quote: match[2]! }
    let found: Place = { ...place, end: from }
    for (const stop of [/["'`\r\n]|$/, /[\s"'`;|&<>]|$/]) {
      const said = tail.slice(0, tail.search(stop)).replace(/[\\/]+$/, '')
      const parts = said.split(/[\\/]+/).filter(Boolean)
      if (!/^[\\/]/.test(said) || parts.length < 2 || !Object.hasOwn(kinds, parts[0]!) || parts.includes('..')) continue
      if (!fs.existsSync(path.join(there, ...parts))) continue
      found = { ...place, end: from + said.length, parts }
      break
    }
    yield found
  }
}

function* textsOf(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (value && typeof value === 'object') for (const inner of Object.values(value)) yield* textsOf(inner)
}

function keyOf([folder, ...rest]: string[], kinds: SourceFolder['kinds']): string | undefined {
  const kind = kinds[folder!]
  if (kind !== 'plugin') return `${kind}/${kind === 'command' || kind === 'rule' ? rest.join('/') : rest[0]}`
  if (rest[0] === 'marketplaces' && rest[1]) return `marketplace/${rest[1]}`
  return rest[0] === 'cache' && rest[2] ? `plugin/${rest[2]}@${rest[1]}` : undefined
}

function ledInto(value: unknown, folders: SourceFolder[]): { needs: string[]; leadsBack?: boolean } {
  const needs = new Set<string>()
  let leadsBack = false
  for (const text of textsOf(value)) {
    for (const folder of folders) {
      for (const { parts } of placesIn(text, folder, folder.root)) {
        const key = parts && keyOf(parts, folder.kinds)
        if (key) needs.add(key)
        else leadsBack = true
      }
    }
  }
  return { needs: [...needs], ...(leadsBack ? { leadsBack } : {}) }
}

const namedIn = (content: Buffer, { root }: SourceFolder): boolean =>
  content.includes(path.basename(root)) && !content.includes(0) && !mentions(content.toString('utf8'), root).next().done

function movedText(text: string, folder: SourceFolder, plan: boolean): string {
  const root = bridgeHome().root
  const beside = path.dirname(root) === path.dirname(folder.root)
  let out = ''
  let end = 0
  for (const place of placesIn(text, folder, plan ? folder.root : root)) {
    if (!place.parts) continue
    const quoted = place.start === 0 || place.quote !== '' || /["'`]/.test(text[place.start - 1]!)
    // The home stays as it was written: a shell takes `~` with a space behind it, but not that space itself.
    if (beside) out += text.slice(end, place.name) + path.basename(root)
    else if (quoted || !/\s/.test(root)) {
      const slashes = text.slice(place.start, place.end).includes('/')
      out += text.slice(end, place.start) + (slashes ? root.replaceAll('\\', '/') : root) + place.quote
    } else continue
    end = place.name + path.basename(folder.root).length
  }
  return out + text.slice(end)
}

function moved<T>(value: T, folders: SourceFolder[], plan = false): T {
  if (typeof value === 'string') return folders.reduce<string>((text, folder) => movedText(text, folder, plan), value) as T
  if (Array.isArray(value)) return value.map((inner) => moved(inner, folders, plan)) as T
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, moved(inner, folders, plan)])) as T
  return value
}

export const sourcePaths = (folders: SourceFolder[]): SourcePaths => ({
  ledInto: (value) => ledInto(value, folders),
  namedIn: (content) => folders.some((folder) => namedIn(content, folder)),
  planned: (value) => moved(value, folders, true),
  moved: (value) => moved(value, folders),
})
