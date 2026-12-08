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
  pathSpecifierMatches,
  resolveTarget,
  type PathRuleContext,
} from './user-deny-paths'
import { shellCommandMatchesRule, type ShellDialect } from './user-deny-shell'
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
    for (const raw of readDenyRulesFromFile(file)) {
      const rule = parseRule(raw.trim(), anchorDir)
      if (rule) rules.push(rule)
    }
  }
  return rules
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
): FileAccess[] {
  const dialect = SHELL_TOOLS[tool]
  if (dialect) {
    const command = stringInput(input, 'command')
    if (!command) return []
    const use = shellFileUse(command, dialect)
    // A relative path after `cd` may resolve against either directory; check both.
    const bases = [cwd, ...use.directories.map((d) => resolveTarget(d, cwd, homeDir))]
    const ignoreCase = process.platform === 'win32' || isWindowsPath(cwd)
    return use.accesses.flatMap(({ path: p, kind }) =>
      bases.flatMap((base) =>
        expandShellGlob(resolveTarget(p, base, homeDir), ignoreCase).map((target) => ({ target, kind })),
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
  return paths.map((p) => ({ target: resolveTarget(p, cwd, homeDir), kind }))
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
  const ruleKind: FileAccessKind | null = READ_TOOLS.has(rule.tool) ? 'read' : EDIT_TOOLS.has(rule.tool) ? 'edit' : null
  if (ruleKind) {
    const ctx: PathRuleContext = { ...call.pathCtx, anchorDir: rule.anchorDir }
    return call.accesses.some(
      (access) => (ruleKind === 'read' || access.kind === 'edit') && pathSpecifierMatches(spec, access.target, ctx),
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
  const ignoreCase =
    process.platform === 'win32' ||
    isWindowsPath(cwd) ||
    ['file_path', 'notebook_path', 'path'].some((key) => isWindowsPath(stringInput(input, key)))
  const call: CallFacts = {
    tool,
    input,
    accesses: fileAccesses(tool, input, cwd, homeDir),
    pathCtx: { cwd, homeDir, ignoreCase },
  }
  return rules.find((rule) => ruleMatches(rule, call))?.raw ?? null
}

/** Clear the settings file stat cache (intended for tests). */
export function clearUserDenyRuleCache(): void {
  fileCache.clear()
}
