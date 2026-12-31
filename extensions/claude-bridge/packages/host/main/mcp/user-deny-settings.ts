import path from 'node:path'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { bareToolName } from './bridge-tool-name'
import type { FileAccessKind } from './user-deny-shell-files'
import fs from 'node:fs'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

interface Entry {
  stat: fs.Stats
  rules: readonly string[]
}

const files = new Map<string, Entry>()
const MAX_SETTINGS_FILES = 256

/** Recheck on every call, including settings added while a workspace is open.
 * An atomic save may preserve the previous timestamp and byte count. */
export function readDenyRulesFromFile(file: string): readonly string[] {
  const cached = files.get(file)
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat) {
      files.delete(file)
      return []
    }
    const prev = cached?.stat
    if (prev && prev.ino === stat.ino && prev.dev === stat.dev && prev.ctimeMs === stat.ctimeMs &&
        prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) return cached.rules

    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { permissions?: { deny?: unknown } }
    const deny = parsed?.permissions?.deny
    const rules = Array.isArray(deny) ? deny.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) : []
    keepLatest(files, file, { stat, rules }, MAX_SETTINGS_FILES)
    return rules
  } catch {
    // A partial write or a transient read error must not replace good rules.
    // Retry on the next call, even if the metadata has not changed.
    return cached?.rules ?? []
  }
}

export function clearUserDenyRuleCache(): void {
  files.clear()
}

export interface UserDenyOptions {
  homeDir?: string
  settingsFiles?: readonly string[]
}

export interface DenyRule {
  raw: string
  tool: string
  specifier?: string
  /** Where a `/path` specifier anchors for this rule's settings source. */
  anchorDir?: string
  /** `!pattern` carve-outs listed after this rule in the same settings file. */
  exceptions?: string[]
}

export const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LspDiagnostics', 'LspHover', 'LspDefinition', 'LspReferences'])
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])

/** `/path` anchor per Claude Code: user settings -> their folder, project settings -> cwd, other files -> their folder. */
function anchorFor(file: string, cwd: string | undefined, homeDir: string): string {
  const dir = path.dirname(file)
  if (path.resolve(file) === path.resolve(bridgeHome(homeDir).settings)) return dir
  return path.basename(dir) === '.claude' ? (cwd ?? path.dirname(dir)) : dir
}

function parseRule(raw: string, anchorDir: string): DenyRule | null {
  const open = raw.indexOf('(')
  if (open === -1) return { raw, tool: bareToolName(raw), anchorDir }
  if (!raw.endsWith(')')) return null
  return { raw, tool: bareToolName(raw.slice(0, open).trim()), specifier: raw.slice(open + 1, -1), anchorDir }
}

export function collectDenyRules(cwd: string | undefined, homeDir: string, options?: UserDenyOptions): DenyRule[] {
  const project = cwd ? projectClaudeDir(cwd, homeDir) : null
  const files = options?.settingsFiles ?? [
    bridgeHome(homeDir).settings,
    ...(project ? [path.join(project, 'settings.json'), path.join(project, 'settings.local.json')] : []),
  ]
  const rules: DenyRule[] = []
  for (const file of files) {
    const entries = readDenyRulesFromFile(file)
    if (!entries.length) continue
    const anchorDir = anchorFor(file, cwd, homeDir)
    const fromFile: DenyRule[] = []
    for (const raw of entries) {
      const rule = parseRule(raw.trim(), anchorDir)
      if (!rule) continue
      const negated = rule.specifier?.trim().startsWith('!') ? negationPattern(rule.specifier) : null
      if (negated === null) {
        fromFile.push(rule)
        continue
      }
      // Claude Code: a `!` pattern carves its paths out of the `path`/`./path`
      // rules of the same kind listed before it in the same settings file.
      const kind = pathRuleKind(rule.tool)
      for (const earlier of fromFile) {
        if (kind && pathRuleKind(earlier.tool) === kind && isRelativeSpecifier(earlier.specifier)) {
          ;(earlier.exceptions ??= []).push(negated)
        }
      }
    }
    rules.push(...fromFile)
  }
  return rules
}

export function pathRuleKind(tool: string): FileAccessKind | null {
  return READ_TOOLS.has(tool) ? 'read' : EDIT_TOOLS.has(tool) ? 'edit' : null
}

function isRelativeSpecifier(specifier: string | undefined): boolean {
  const spec = specifier?.trim()
  return !!spec && spec !== '*' && !/^(\/|~|[A-Za-z]:|\\\\)/.test(spec)
}

/** A `!` pattern is read relative to the working directory even when `/`, `~/` or `//` follows. */
function negationPattern(specifier: string): string {
  const pattern = specifier.trim().slice(1)
  return /^[/~]/.test(pattern) ? `./${pattern.replace(/^\/+/, '')}` : pattern
}
