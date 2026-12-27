// The person's rule files (`rules/*.md`, their own and the project's) as every
// engine must understand them: which files a rule is for, and whether a file
// is one of them. A rule without `paths` always applies.
import fs from 'node:fs'
import path from 'node:path'
import { ruleIndex } from '../sync/rule-index'
import { userConfigSnapshot } from './user-config-snapshot'
import { bashFile } from './bash-file'
import { parseUserFrontmatter } from '../user-frontmatter'
import type { ConfigurationRejection } from './skills-snapshot'

export interface RuleFile {
  /** Its path under the rules folder. */
  name: string
  owner: 'user' | 'project' | 'plugin'
  /** The files it is for; empty: it always applies. */
  patterns: string[]
  text: string
}

const slashes = (value: string) => value.replaceAll('\\', '/')
const isAbsolute = (value: string) => value.startsWith('/') || /^[a-z]:\//i.test(value)

function expandBraces(pattern: string, budget = { remaining: 256 }): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern)
  if (!match) {
    if (--budget.remaining < 0) throw new Error('Too many expanded rule globs; split the paths list')
    return [pattern]
  }
  const choices = match[1]!.split(',')
  if (choices.length < 2)
    throw new Error(`Unsupported rule glob: ${pattern}. Replace braces with an explicit paths list.`)
  return choices.flatMap((choice) =>
    expandBraces(pattern.slice(0, match.index) + choice + pattern.slice(match.index + match[0].length), budget),
  )
}

/** The globs of a rule's `paths`, one alternative each, with `/` between folders. */
export function rulePatterns(meta: Record<string, unknown>): string[] {
  const paths = typeof meta.paths === 'string' ? [meta.paths] : Array.isArray(meta.paths) ? meta.paths : []
  return paths
    .filter((item): item is string => typeof item === 'string')
    .flatMap((pattern) => expandBraces(pattern))
    .map(slashes)
}

/** A path or a glob as the workspace folder `cwd` reads it. */
export function inWorkspace(value: string, cwd: string): string {
  const given = slashes(value)
  return isAbsolute(given) ? given : `${slashes(cwd).replace(/\/$/, '')}/${given}`
}

/** Whether a rule with these globs is for `file`. A path on a Windows drive has
 *  no case: the model and the rule may write it differently. */
export function ruleIsFor(patterns: readonly string[], cwd: string, file: string): boolean {
  const target = path.posix.normalize(inWorkspace(file, cwd))
  const fold = /^[a-z]:\//i.test(target) ? (value: string) => value.toLowerCase() : (value: string) => value
  const root = `${path.posix.normalize(slashes(cwd)).replace(/\/$/, '')}/`
  // Matched below the folder, so a `[` or a `(` in its own name is no glob.
  const below = fold(target).startsWith(fold(root)) ? fold(target).slice(root.length) : undefined
  return patterns.some((pattern) =>
    isAbsolute(pattern)
      ? path.posix.matchesGlob(fold(target), fold(pattern))
      : below !== undefined && path.posix.matchesGlob(below, fold(pattern.replace(/^\.\//, ''))),
  )
}

/** The workspace file a tool call reads or changes, if it names one. */
export function fileOfCall(tool: string, input: unknown, output?: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  if (tool === 'Bash') return bashFile(input, output)
  const { file_path, notebook_path } = input as Record<string, unknown>
  const file = ['Read', 'Write', 'Edit'].includes(tool)
    ? file_path
    : tool === 'NotebookEdit'
      ? notebook_path
      : undefined
  return typeof file === 'string' ? file : undefined
}

function rulesIn(dir: string, owner: RuleFile['owner'], reject?: ConfigurationRejection): Map<string, RuleFile | null> {
  const found = new Map<string, RuleFile | null>()
  if (!fs.existsSync(dir)) return found
  let names: string[] = []
  try {
    names = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(slashes)
  } catch (error) {
    reject?.('rules', error)
  }
  for (const name of names.filter((entry) => entry.endsWith('.md')).sort()) {
    const file = path.join(dir, name)
    try {
      if (!fs.statSync(file).isFile()) continue
      const { meta, body } = parseUserFrontmatter(fs.readFileSync(file, 'utf8'), file)
      found.set(name, { name, owner, patterns: rulePatterns(meta), text: body.trim() })
    } catch (error) {
      // Kept by name: a broken project rule must not bring back the person's rule it replaces.
      found.set(name, null)
      reject?.(`rules/${name}`, error)
    }
  }
  return found
}

/** The synced rules of a chat, the person's before the project's. A project
 *  rule takes the place of the person's rule with the same name, as in the
 *  folder an engine with rule files of its own gets (userConfigSnapshot). */
export function syncedRules(tokenHash: string, cwd: string | undefined, reject?: ConfigurationRejection): RuleFile[] {
  const index = ruleIndex(JSON.stringify([tokenHash, cwd]), () => {
    const roots = userConfigSnapshot(tokenHash, cwd)
    const diagnostics: [string, unknown][] = []
    const report = (name: string, error: unknown) => {
      diagnostics.push([name, error])
    }
    const project = roots.project
      ? rulesIn(path.join(roots.project, 'rules'), 'project', report)
      : new Map<string, RuleFile | null>()
    const user = rulesIn(path.join(roots.user, 'rules'), 'user', report)
    for (const name of project.keys()) user.delete(name)
    const rules = [...user.values(), ...project.values()].filter((rule): rule is RuleFile => !!rule?.text)
    if (fs.existsSync(roots.pluginRoot)) {
      for (const dir of fs.readdirSync(roots.pluginRoot, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue
        const entries = rulesIn(path.join(roots.pluginRoot, dir.name, 'rules'), 'plugin', (name, error) =>
          report(dir.name + '/' + name, error),
        )
        for (const rule of entries.values()) if (rule?.text) rules.push({ ...rule, name: dir.name + '/' + rule.name })
      }
    }
    return { roots: [roots.user, ...(roots.project ? [roots.project] : [])], rules, diagnostics }
  })
  if (reject) for (const [name, error] of index.diagnostics) reject(name, error)
  return index.rules
}
