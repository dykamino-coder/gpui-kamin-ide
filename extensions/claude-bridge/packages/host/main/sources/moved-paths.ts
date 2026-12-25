// Paths into the folder of Claude Code inside a hook, a connector or a status
// line. One of a thing that is now in Bridge's folder leads there; any other
// stays: the script of a hook may lie outside of everything Bridge brings.
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome, claudeHome } from '../bridge-home'
import { isObject } from './found'

const KINDS = { skills: 'skill', commands: 'command', agents: 'agent', rules: 'rule', plugins: 'plugin' } as const
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The home folder as people and programs write it, with either separator, also a doubled one. */
function homes(): string {
  const parts = path.dirname(claudeHome().root).split(/[\\/]+/)
  const below = (from: string, rest: string[]) => [from, ...rest.map(escaped)].join('[\\\\/]+')
  const drive = /^([a-z]):$/i.exec(parts[0]!)
  const names = ['HOME', 'USERPROFILE'].flatMap((name) => [`$${name}`, `\${${name}}`, `%${name}%`, `$env:${name}`, `\${env:${name}}`])
  return [below(escaped(parts[0]!), parts.slice(1)), ...(drive ? [below(`(?:/mnt)?/${drive[1]}`, parts.slice(1))] : []), ...['~', ...names].map(escaped)].join('|')
}
/** `[whole match, home, a quote that ends after it, separator]` */
const mentions = (text: string) =>
  text.matchAll(new RegExp(`(?<![\\w.~$%-])(${homes()})(["']?)([\\\\/]+)\\.claude(?![\\w-]|\\.\\w)`, process.platform === 'win32' ? 'gi' : 'g'))

interface Place {
  start: number
  /** Where `.claude` begins, and where the path ends. */
  name: number
  end: number
  home: string
  quote: string
  /** `['skills', 'review', 'run.sh']`; missing: it leads to nothing in `root` that can be brought. */
  parts?: string[]
}

/** Every path into the folder of Claude Code. Without quotes a path with a space
 *  in it has no clear end: the longest one that is there is taken. */
function* placesIn(text: string, root: string): Generator<Place> {
  if (!text.includes('.claude')) return
  for (const match of mentions(text)) {
    const from = match.index + match[0].length
    const tail = text.slice(from)
    const place = { start: match.index, name: from - '.claude'.length, home: match[1]!, quote: match[2]! }
    let found: Place = { ...place, end: from }
    for (const stop of [/["'`\r\n]|$/, /[\s"'`;|&<>]|$/]) {
      const said = tail.slice(0, tail.search(stop)).replace(/[\\/]+$/, '')
      const parts = said.split(/[\\/]+/).filter(Boolean)
      if (!/^[\\/]/.test(said) || parts.length < 2 || !Object.hasOwn(KINDS, parts[0]!) || parts.includes('..')) continue
      if (!fs.existsSync(path.join(root, ...parts))) continue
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

function keyOf([folder, ...rest]: string[]): string | undefined {
  const kind = KINDS[folder as keyof typeof KINDS]
  if (kind !== 'plugin') return `${kind}/${kind === 'command' || kind === 'rule' ? rest.join('/') : rest[0]}`
  if (rest[0] === 'marketplaces' && rest[1]) return `marketplace/${rest[1]}`
  return rest[0] === 'cache' && rest[2] ? `plugin/${rest[2]}@${rest[1]}` : undefined
}

/** The things a value leads into, by key, and whether it leads to anything else in the folder of Claude Code. */
export function ledInto(value: unknown): { needs: string[]; leadsBack?: boolean } {
  const needs = new Set<string>()
  let leadsBack = false
  for (const text of textsOf(value)) {
    for (const { parts } of placesIn(text, claudeHome().root)) {
      const key = parts && keyOf(parts)
      if (key) needs.add(key)
      else leadsBack = true
    }
  }
  return { needs: [...needs], ...(leadsBack ? { leadsBack } : {}) }
}

/** Whether a file names the folder of Claude Code in the home of the person. */
export const namesClaudeHome = (content: Buffer): boolean =>
  content.includes('.claude') && !content.includes(0) && !mentions(content.toString('utf8')).next().done

function movedText(text: string): string {
  const root = bridgeHome().root
  const beside = path.dirname(root) === path.dirname(claudeHome().root)
  let out = ''
  let end = 0
  for (const place of placesIn(text, root)) {
    if (!place.parts) continue
    const quoted = place.start === 0 || place.quote !== '' || /["'`]/.test(text[place.start - 1]!)
    // The home stays as it was written: a shell takes `~` with a space behind it, but not that space itself.
    if (beside) out += text.slice(end, place.name) + path.basename(root)
    else if (quoted || !/\s/.test(root)) {
      const slashes = text.slice(place.start, place.end).includes('/')
      out += text.slice(end, place.start) + (slashes ? root.replaceAll('\\', '/') : root) + place.quote
    } else continue
    end = place.name + '.claude'.length
  }
  return out + text.slice(end)
}

/** The value with every such path in it led to Bridge's folder. */
export function movedPaths<T>(value: T): T {
  if (typeof value === 'string') return movedText(value) as T
  if (Array.isArray(value)) return value.map(movedPaths) as T
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, movedPaths(inner)])) as T
  return value
}
