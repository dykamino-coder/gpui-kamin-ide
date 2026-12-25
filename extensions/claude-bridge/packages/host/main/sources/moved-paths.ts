// Paths into the folder of Claude Code inside a hook, a connector or a status
// line. One of a thing that is now in Bridge's folder leads there; any other
// stays: the script of a hook may lie outside of everything Bridge brings.
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome, claudeHome } from '../bridge-home'
import { isObject } from './found'

const KINDS = { skills: 'skill', commands: 'command', agents: 'agent', rules: 'rule', plugins: 'plugin' } as const
const windows = process.platform === 'win32'
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The folder as people and programs write it. */
function spellings(root: string): string[] {
  const slashes = root.replaceAll('\\', '/')
  const drive = /^([a-z]):\//i.exec(slashes)
  const own = [root, slashes, ...(drive ? [`/${drive[1]!.toLowerCase()}/${slashes.slice(3)}`] : [])]
  return [...own, ...['~', '$HOME', '${HOME}', '%USERPROFILE%', '$env:USERPROFILE'].flatMap((home) => [`${home}/.claude`, `${home}\\.claude`])]
}

/** `[whole match, spelling, separator, folder of a kind, the rest of the path]` */
const pathsInto = (text: string) => text.matchAll(new RegExp(
  `(${spellings(claudeHome().root).map(escaped).join('|')})([\\\\/]+)(${Object.keys(KINDS).join('|')})((?:[\\\\/]+[^\\\\/"'\\s;|&<>]+)*)`, windows ? 'gi' : 'g'))

/** Keys of the things a text leads into: it does not work without them. */
export function neededBy(value: unknown): string[] {
  const needs = new Set<string>()
  for (const [, , , folder, rest] of pathsInto(JSON.stringify(value ?? '').replaceAll('\\\\', '\\'))) {
    const parts = rest!.split(/[\\/]+/).filter(Boolean)
    const kind = KINDS[folder!.toLowerCase() as keyof typeof KINDS]
    if (kind === 'plugin') {
      if (parts[0] === 'cache' && parts[2]) needs.add(`plugin/${parts[2]}@${parts[1]}`)
      else if (parts[0] === 'marketplaces' && parts[1]) needs.add(`marketplace/${parts[1]}`)
    } else if (parts[0]) needs.add(`${kind}/${kind === 'command' || kind === 'rule' ? parts.join('/') : parts[0]}`)
  }
  return [...needs]
}

function movedText(text: string): string {
  let out = ''
  let end = 0
  for (const match of pathsInto(text)) {
    const [whole, , separator, folder, rest] = match
    const parts = rest!.split(/[\\/]+/).filter(Boolean)
    const target = path.join(bridgeHome().root, folder!, ...parts)
    if (!parts.length || !fs.existsSync(target)) continue
    out += text.slice(end, match.index) + (separator!.includes('/') ? target.replaceAll('\\', '/') : target)
    end = match.index + whole.length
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
