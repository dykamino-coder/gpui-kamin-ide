import fs from 'node:fs'
import path from 'node:path'
import { fileOfCall, ruleIsFor } from '../pty/rule-files'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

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
  keepLatest(published, settingsDir, rules, 32)
  return rules.filter((rule) => ruleIsFor(rule.patterns, cwd, file)).map((rule) => rule.body)
}
function readRules(settingsDir: string): Rule[] {
  const workspace = path.join(settingsDir, '.agents')
  const manifest = path.join(workspace, 'bridge-conditional-rules.json')
  try {
    return JSON.parse(fs.readFileSync(manifest, 'utf8')) as Rule[]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
