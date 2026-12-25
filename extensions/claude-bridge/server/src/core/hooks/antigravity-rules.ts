import fs from 'node:fs'
import path from 'node:path'
import { fileOfCall, ruleIsFor } from '../pty/rule-files'

/** Native glob activation does not inspect Bridge MCP arguments (agy 1.5.21).
 * Feed matching rules to the next invocation in this conversation instead. */
export function antigravityToolRules(settingsDir: string, cwd: string, tool: string, args: unknown): string[] {
  const file = settingsDir ? fileOfCall(tool, args) : undefined
  if (file === undefined) return []
  const workspace = path.join(settingsDir, '.agents')
  const roots = [workspace]
  const plugins = path.join(workspace, 'plugins')
  if (fs.existsSync(plugins))
    for (const entry of fs.readdirSync(plugins, { withFileTypes: true }))
      if (entry.isDirectory()) roots.push(path.join(plugins, entry.name))
  return roots.flatMap((root) => {
    const manifest = path.join(root, 'bridge-conditional-rules.json')
    if (!fs.existsSync(manifest)) return []
    const rules = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { patterns: string[]; body: string }[]
    return rules.filter((rule) => ruleIsFor(rule.patterns, cwd, file)).map((rule) => rule.body)
  })
}
