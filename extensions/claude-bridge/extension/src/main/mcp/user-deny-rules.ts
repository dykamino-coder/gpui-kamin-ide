// Enforces Claude Code `permissions.deny` rules from user/project settings
// (`~/.claude/settings.json`, `<cwd>/.claude/settings.json`,
// `<cwd>/.claude/settings.local.json`) on Bridge MCP tool calls across all
// engines, including in `bypassPermissions` mode.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shellCommandMatchesRule } from './user-deny-shell'

export interface UserDenyOptions {
  homeDir?: string
  settingsFiles?: readonly string[]
}

interface CacheEntry {
  mtimeMs: number
  size: number
  rules: readonly string[]
}

const fileCache = new Map<string, CacheEntry>()
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

/** Claude Code permission rule tool groups: `Read(...)` covers all file-reading
 *  tools and `Edit(...)` covers all file-writing tools. */
const TOOL_GROUPS: Readonly<Record<string, ReadonlySet<string>>> = {
  Read: new Set(['Read', 'Grep', 'Glob']),
  Edit: new Set(['Edit', 'Write', 'NotebookEdit']),
}

/** Strip Bridge MCP namespace so `Read` and `mcp__bridge__Read` match identically. */
function normalizeToolName(name: string): string {
  return name.startsWith('mcp__bridge__') ? name.slice('mcp__bridge__'.length) : name
}

function ruleAppliesToTool(ruleTool: string, normalizedTool: string): boolean {
  if (ruleTool === '*' || ruleTool === normalizedTool) return true
  return TOOL_GROUPS[ruleTool]?.has(normalizedTool) ?? false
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

function collectDenyRules(cwd: string | undefined, options?: UserDenyOptions): string[] {
  const files = options?.settingsFiles ?? [
    path.join(options?.homeDir ?? os.homedir(), '.claude', 'settings.json'),
    ...(cwd
      ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]
      : []),
  ]
  const rules: string[] = []
  for (const file of files) {
    for (const rule of readDenyRulesFromFile(file)) rules.push(rule.trim())
  }
  return rules
}

/** Normalize slashes and Windows drive letters (`C:\a` -> `/c/a`). */
function normalizePath(p: string): string {
  const slashed = p.replaceAll('\\', '/')
  return WINDOWS_DRIVE.test(p) ? `/${slashed[0]!.toLowerCase()}${slashed.slice(2)}` : slashed
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function globToRegex(pattern: string, ignoreCase: boolean, pathMode: boolean): RegExp {
  let out = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\' && i + 1 < pattern.length) {
      out += escapeRegex(pattern[++i]!)
    } else if (pathMode && pattern.startsWith('**/', i)) {
      out += '(?:.*/)?'
      i += 2
    } else if (pathMode && pattern.slice(i) === '/**') {
      out += '(?:/.*)?'
      i += 2
    } else if (pattern.startsWith('**', i)) {
      out += '.*'
      i += 1
    } else if (ch === '*') {
      out += pathMode ? '[^/]*' : '.*'
    } else if (ch === '?') {
      out += pathMode ? '[^/]' : '.'
    } else {
      out += escapeRegex(ch)
    }
  }
  return new RegExp(out + '$', ignoreCase ? 'i' : '')
}

function relativeTo(root: string, target: string, ignoreCase: boolean): string | null {
  const base = (ignoreCase ? root.toLowerCase() : root).replace(/\/+$/, '')
  const candidate = ignoreCase ? target.toLowerCase() : target
  if (base === '') return target.startsWith('/') ? target.slice(1) : null
  if (candidate === base) return ''
  return candidate.startsWith(base + '/') ? target.slice(base.length + 1) : null
}

function pathSpecifierMatches(specifier: string, filePath: string, cwd: string | undefined, homeDir: string): boolean {
  const ignoreCase = process.platform === 'win32' || WINDOWS_DRIVE.test(filePath) || WINDOWS_DRIVE.test(cwd ?? '')
  const normCwd = cwd ? normalizePath(cwd) : undefined
  const target = path.posix.resolve(normCwd ?? '/', normalizePath(filePath))
  const rule = specifier.trim().replaceAll('\\', '/')
  if (!rule) return false

  let root: string | null = normCwd ?? null
  let pat = rule
  let anchored = false
  if (rule.startsWith('//')) {
    root = '/'
    pat = rule.slice(2)
    anchored = true
  } else if (rule.startsWith('~/')) {
    root = normalizePath(homeDir)
    pat = rule.slice(2)
    anchored = true
  } else if (rule.startsWith('./')) {
    pat = rule.slice(2)
    anchored = true
  } else if (rule.startsWith('/')) {
    pat = rule.slice(1)
    anchored = true
  }

  const rel = root !== null ? relativeTo(root, target, ignoreCase) : null
  if (rel !== null) {
    const cleanPat = pat.replace(/\/+$/, '')
    if (globToRegex(cleanPat, ignoreCase, true).test(rel)) return true
    if (!anchored && !cleanPat.includes('/')) {
      const base = path.posix.basename(rel)
      if (globToRegex(cleanPat, ignoreCase, true).test(base)) return true
      if (globToRegex(`**/${cleanPat}`, ignoreCase, true).test(rel)) return true
    }
    if (!/[*?]/.test(cleanPat)) {
      const targetCmp = ignoreCase ? rel.toLowerCase() : rel
      const patCmp = ignoreCase ? cleanPat.toLowerCase() : cleanPat
      if (targetCmp === patCmp || targetCmp.startsWith(patCmp + '/')) return true
    }
  }

  // Fallback for direct Windows/POSIX full-path rules without `//` prefix.
  const normRule = normalizePath(specifier.trim())
  return globToRegex(normRule, ignoreCase, true).test(target)
}

function webSpecifierMatches(specifier: string, url: string): boolean {
  const rule = specifier.trim()
  if (rule.startsWith('domain:')) {
    const wanted = rule.slice('domain:'.length).toLowerCase()
    try {
      const host = new URL(url).hostname.toLowerCase()
      return host === wanted || host.endsWith('.' + wanted)
    } catch {
      return false
    }
  }
  return globToRegex(rule, true, false).test(url)
}

function parseRule(rule: string): { tool: string; specifier?: string } | null {
  const open = rule.indexOf('(')
  if (open === -1) return { tool: normalizeToolName(rule) }
  if (!rule.endsWith(')')) return null
  return { tool: normalizeToolName(rule.slice(0, open).trim()), specifier: rule.slice(open + 1, -1) }
}

function extractFilePaths(tool: string, input: Record<string, unknown>, cwd: string | undefined): string[] {
  const out: string[] = []
  for (const key of ['file_path', 'notebook_path', 'path'] as const) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) out.push(value.trim())
  }
  const base = typeof input.path === 'string' && input.path.trim() ? input.path.trim() : cwd
  if (tool === 'Glob' && typeof input.pattern === 'string' && input.pattern.trim()) {
    out.push(base ? path.join(base, input.pattern.trim()) : input.pattern.trim())
  }
  if (tool === 'Grep' && typeof input.glob === 'string' && input.glob.trim()) {
    out.push(base ? path.join(base, input.glob.trim()) : input.glob.trim())
  }
  return out
}

/** Return the first matching Claude `permissions.deny` rule for a Bridge MCP call, or `null`. */
export function findMatchingUserDenyRule(
  toolName: string,
  input: Record<string, unknown>,
  cwd?: string,
  options?: UserDenyOptions,
): string | null {
  const normalizedTool = normalizeToolName(toolName)
  const homeDir = options?.homeDir ?? os.homedir()
  for (const rawRule of collectDenyRules(cwd, options)) {
    const parsed = parseRule(rawRule)
    if (!parsed) continue
    if (!ruleAppliesToTool(parsed.tool, normalizedTool)) continue
    if (parsed.specifier === undefined || parsed.specifier === '*') return rawRule
    if (FILE_TOOLS.has(normalizedTool)) {
      const paths = extractFilePaths(normalizedTool, input, cwd)
      if (paths.some((p) => pathSpecifierMatches(parsed.specifier!, p, cwd, homeDir))) return rawRule
    } else if (SHELL_TOOLS.has(normalizedTool)) {
      if (
        typeof input.command === 'string' &&
        shellCommandMatchesRule(parsed.specifier, input.command, normalizedTool === 'PowerShell')
      ) {
        return rawRule
      }
    } else if (normalizedTool === 'WebFetch') {
      if (typeof input.url === 'string' && webSpecifierMatches(parsed.specifier, input.url)) return rawRule
    }
  }
  return null
}

/** Clear the settings file stat cache (intended for tests). */
export function clearUserDenyRuleCache(): void {
  fileCache.clear()
}
