// Enforces Claude Code `permissions.deny` rules from user/project settings
// (`~/.claude/settings.json`, `<cwd>/.claude/settings.json`,
// `<cwd>/.claude/settings.local.json`) on Bridge tool calls for every engine,
// including in `bypassPermissions` mode.
//
// One mechanism: a call is described by its tool name, its primary content
// (shell command, URL) and the files it reads or changes; a rule is matched
// against that description. Path rules work on files, not on tool names, so
// `Read(path)` covers every file access (Read, Grep, Glob, LSP, Edit, Write,
// NotebookEdit and files named by shell commands) and `Edit(path)` every
// change. Bash/PowerShell rules see every part of a compound command.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  expandShellGlob,
  isWindowsPath,
  pathSpecifierCovers,
  resolveTarget,
  targetSpellings,
  type PathRuleContext,
} from './user-deny-paths'
import type { ShellDialect } from './user-deny-shell'
import { shellCommandMatchesRule } from './user-deny-shell-commands'
import { shellFileUse, type FileAccessKind } from './user-deny-shell-files'

export interface UserDenyOptions {
  homeDir?: string
  settingsFiles?: readonly string[]
}

interface CacheEntry {
  mtimeMs: number
  size: number
  rules: readonly string[]
}

interface DenyRule {
  raw: string
  tool: string
  specifier?: string
  /** Where a `/path` specifier anchors for this rule's settings source. */
  anchorDir?: string
  /** `!pattern` carve-outs listed after this rule in the same settings file. */
  exceptions?: string[]
}

interface FileAccess {
  target: string
  kind: FileAccessKind
}

const fileCache = new Map<string, CacheEntry>()
const BRIDGE_PREFIX = 'mcp__bridge__'
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LspDiagnostics', 'LspHover', 'LspDefinition', 'LspReferences'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
const SHELL_TOOLS: Readonly<Record<string, ShellDialect>> = { Bash: 'bash', PowerShell: 'powershell' }
/** Bare `Read`/`Edit` rules stand for their whole tool family. */
const TOOL_FAMILIES: Readonly<Record<string, ReadonlySet<string>>> = { Read: READ_TOOLS, Edit: EDIT_TOOLS }
/** Primary content fields cannot be matched with `Tool(param:value)` (Claude Code ignores such rules). */
const PRIMARY_FIELDS = new Set(['command', 'file_path', 'path', 'notebook_path', 'url'])
const PARAMETER_RULE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]*)$/

/** Strip the Bridge MCP namespace so `Read` and `mcp__bridge__Read` match identically. */
function normalizeToolName(name: string): string {
  return name.startsWith(BRIDGE_PREFIX) ? name.slice(BRIDGE_PREFIX.length) : name
}

function readDenyRulesFromFile(filePath: string): readonly string[] {
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  } catch {
    fileCache.delete(filePath)
    return []
  }
  const cached = fileCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.rules
  let rules: string[] = []
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { permissions?: { deny?: unknown } }
    if (Array.isArray(parsed?.permissions?.deny)) {
      rules = parsed.permissions.deny.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    }
  } catch {
    rules = []
  }
  fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, rules })
  return rules
}

/** `/path` anchor per Claude Code: user settings -> `~/.claude`, project settings -> cwd, other files -> their folder. */
function anchorFor(file: string, cwd: string | undefined, homeDir: string): string {
  const dir = path.dirname(file)
  if (path.resolve(file) === path.resolve(homeDir, '.claude', 'settings.json')) return dir
  return path.basename(dir) === '.claude' ? (cwd ?? path.dirname(dir)) : dir
}

function parseRule(raw: string, anchorDir: string): DenyRule | null {
  const open = raw.indexOf('(')
  if (open === -1) return { raw, tool: normalizeToolName(raw), anchorDir }
  if (!raw.endsWith(')')) return null
  return { raw, tool: normalizeToolName(raw.slice(0, open).trim()), specifier: raw.slice(open + 1, -1), anchorDir }
}

function collectDenyRules(cwd: string | undefined, homeDir: string, options?: UserDenyOptions): DenyRule[] {
  const files = options?.settingsFiles ?? [
    path.join(homeDir, '.claude', 'settings.json'),
    ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : []),
  ]
  const rules: DenyRule[] = []
  for (const file of files) {
    const anchorDir = anchorFor(file, cwd, homeDir)
    const fromFile: DenyRule[] = []
    for (const raw of readDenyRulesFromFile(file)) {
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

function pathRuleKind(tool: string): FileAccessKind | null {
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

/** Does a path rule cover the target, after its carve-outs? A carve-out never
 *  reopens a file inside a directory the rule blocks as a whole. */
function pathRuleCovers(rule: DenyRule, target: string, ctx: Omit<PathRuleContext, 'anchorDir'>): boolean {
  const full: PathRuleContext = { ...ctx, anchorDir: rule.anchorDir }
  const cover = pathSpecifierCovers(rule.specifier!, target, full)
  if (cover !== 'file' || !rule.exceptions) return cover !== null
  return !rule.exceptions.some((pattern) => pathSpecifierCovers(pattern, target, full) !== null)
}

function globRegex(pattern: string): RegExp {
  return new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replaceAll('*', '.*')
      .replaceAll('?', '.')}$`,
  )
}

function toolNameMatches(ruleTool: string, tool: string): boolean {
  if (ruleTool === tool) return true
  if (!/[*?]/.test(ruleTool)) return false
  const re = globRegex(ruleTool)
  return re.test(tool) || re.test(BRIDGE_PREFIX + tool)
}

function stringInput(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Files a call reads or changes, as absolute POSIX-form paths. */
function fileAccesses(
  tool: string,
  input: Record<string, unknown>,
  cwd: string | undefined,
  homeDir: string,
  windowsNames: boolean,
): FileAccess[] {
  const dialect = SHELL_TOOLS[tool]
  if (dialect) {
    const command = stringInput(input, 'command')
    if (!command) return []
    const use = shellFileUse(command, dialect)
    // A relative path after `cd` may resolve against either directory; check both.
    const bases = [cwd, ...use.directories.map((d) => resolveTarget(d, cwd, homeDir, windowsNames))]
    return use.accesses.flatMap(({ path: p, kind }) =>
      bases.flatMap((base) =>
        expandShellGlob(resolveTarget(p, base, homeDir, windowsNames), windowsNames, dialect === 'powershell').flatMap(
          (expanded) => targetSpellings(expanded, undefined, homeDir, windowsNames).map((target) => ({ target, kind })),
        ),
      ),
    )
  }
  const kind: FileAccessKind | null = READ_TOOLS.has(tool) ? 'read' : EDIT_TOOLS.has(tool) ? 'edit' : null
  if (!kind) return []
  const paths = ['file_path', 'notebook_path', 'path'].flatMap((key) => stringInput(input, key) ?? [])
  const base = stringInput(input, 'path') ?? cwd
  const pattern =
    tool === 'Glob' ? stringInput(input, 'pattern') : tool === 'Grep' ? stringInput(input, 'glob') : undefined
  if (pattern) paths.push(base ? path.join(base, pattern) : pattern)
  return paths.flatMap((p) => targetSpellings(p, cwd, homeDir, windowsNames).map((target) => ({ target, kind })))
}

function webSpecifierMatches(specifier: string, url: string): boolean {
  const rule = specifier.trim()
  if (rule.startsWith('domain:')) {
    const wanted = rule.slice('domain:'.length).toLowerCase()
    try {
      const host = new URL(url).hostname.toLowerCase()
      return host === wanted || host.endsWith(`.${wanted}`)
    } catch {
      return false
    }
  }
  return new RegExp(globRegex(rule).source, 'i').test(url)
}

function parameterRuleMatches(specifier: string, input: Record<string, unknown>): boolean {
  const match = PARAMETER_RULE.exec(specifier)
  if (!match || PRIMARY_FIELDS.has(match[1]!)) return false
  const value = input[match[1]!]
  if (value === undefined || value === null || typeof value === 'object') return false
  return globRegex(match[2]!.trim()).test(String(value))
}

interface CallFacts {
  tool: string
  input: Record<string, unknown>
  accesses: FileAccess[]
  pathCtx: Omit<PathRuleContext, 'anchorDir'>
}

function ruleMatches(rule: DenyRule, call: CallFacts): boolean {
  const { tool, input } = call
  const spec = rule.specifier
  if (spec === undefined || spec.trim() === '*') {
    return toolNameMatches(rule.tool, tool) || (TOOL_FAMILIES[rule.tool]?.has(tool) ?? false)
  }
  if (toolNameMatches(rule.tool, tool) && parameterRuleMatches(spec, input)) return true
  // Path rules: a read rule covers every access to the path, an edit rule every change.
  const ruleKind = pathRuleKind(rule.tool)
  if (ruleKind) {
    return call.accesses.some(
      (access) => (ruleKind === 'read' || access.kind === 'edit') && pathRuleCovers(rule, access.target, call.pathCtx),
    )
  }
  // Shell rules apply to both shell tools, each parsed in its own dialect.
  const dialect = SHELL_TOOLS[tool]
  if (dialect && SHELL_TOOLS[rule.tool]) {
    const command = stringInput(input, 'command')
    return command !== undefined && shellCommandMatchesRule(spec, command, dialect)
  }
  if (tool === 'WebFetch' && rule.tool === 'WebFetch') {
    const url = stringInput(input, 'url')
    return url !== undefined && webSpecifierMatches(spec, url)
  }
  return false
}

/** Return the first matching Claude `permissions.deny` rule for a Bridge MCP call, or `null`. */
export function findMatchingUserDenyRule(
  toolName: string,
  input: Record<string, unknown>,
  cwd?: string,
  options?: UserDenyOptions,
): string | null {
  const homeDir = options?.homeDir ?? os.homedir()
  const rules = collectDenyRules(cwd, homeDir, options)
  if (rules.length === 0) return null
  const tool = normalizeToolName(toolName)
  // Windows file names compare case-insensitively and lose trailing dots,
  // spaces and stream suffixes; the same rules hold for a Windows-style path.
  const ignoreCase =
    windowsHost(cwd) || ['file_path', 'notebook_path', 'path'].some((key) => isWindowsPath(stringInput(input, key)))
  const call: CallFacts = {
    tool,
    input,
    accesses: fileAccesses(tool, input, cwd, homeDir, ignoreCase),
    pathCtx: { cwd, homeDir, ignoreCase },
  }
  return rules.find((rule) => ruleMatches(rule, call))?.raw ?? null
}

function windowsHost(cwd: string | undefined): boolean {
  return process.platform === 'win32' || isWindowsPath(cwd)
}

/** Path rules of the Read family: what a search must not return. */
function readPathRules(rules: readonly DenyRule[]): DenyRule[] {
  return rules.filter(
    (rule) => READ_TOOLS.has(rule.tool) && rule.specifier !== undefined && rule.specifier.trim() !== '*',
  )
}

/**
 * Predicate for search tools (Grep, Glob): true for a file the user's Read
 * deny rules cover, so its name and content never leave the tool. `null` when
 * no such rule exists, so searches without rules pay nothing.
 */
export function userReadDenyFilter(cwd?: string, options?: UserDenyOptions): ((file: string) => boolean) | null {
  const homeDir = options?.homeDir ?? os.homedir()
  const rules = readPathRules(collectDenyRules(cwd, homeDir, options))
  if (rules.length === 0) return null
  const cache = new Map<string, boolean>()
  return (file) => {
    const cached = cache.get(file)
    if (cached !== undefined) return cached
    const ignoreCase = windowsHost(cwd) || isWindowsPath(file)
    const targets = targetSpellings(file, cwd, homeDir, ignoreCase)
    const denied = rules.some((rule) =>
      targets.some((target) => pathRuleCovers(rule, target, { cwd, homeDir, ignoreCase })),
    )
    if (cache.size > 4096) cache.clear()
    cache.set(file, denied)
    return denied
  }
}

/** Clear the settings file stat cache (intended for tests). */
export function clearUserDenyRuleCache(): void {
  fileCache.clear()
}
