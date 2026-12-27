import fs from 'node:fs'
import path from 'node:path'
import { fileOfCall, ruleIsFor } from '../pty/rule-files'

type Rule = { patterns: string[]; body: string }
const published = new Map<string, Rule[]>()
export function forgetToolRules(settingsDir: string) {
  published.delete(settingsDir)
}

/** Native glob activation does not inspect Bridge MCP arguments (agy 1.5.21).
 * Feed matching rules to the next invocation in this conversation instead. */
export function antigravityToolRules(
  settingsDir: string,
  cwd: string,
  tool: string,
  args: unknown,
  output?: unknown,
): string[] {
  const file = settingsDir ? fileOfCall(tool, args, output) : undefined
  if (file === undefined) return []
  const rules = published.get(settingsDir) ?? readRules(settingsDir)
  published.set(settingsDir, rules)
  if (published.size > 32) published.delete(published.keys().next().value!)
  return rules.filter((rule) => ruleIsFor(rule.patterns, cwd, file)).map((rule) => rule.body)
}
function readRules(settingsDir: string): Rule[] {
  const workspace = path.join(settingsDir, '.agents')
  const roots = [workspace]
  const plugins = path.join(workspace, 'plugins')
  if (fs.existsSync(plugins))
    for (const entry of fs.readdirSync(plugins, { withFileTypes: true }))
      if (entry.isDirectory()) roots.push(path.join(plugins, entry.name))
  return roots.flatMap((root) => {
    const manifest = path.join(root, 'bridge-conditional-rules.json')
    if (!fs.existsSync(manifest)) return []
    return JSON.parse(fs.readFileSync(manifest, 'utf8')) as Rule[]
  })
}
