import fs from 'node:fs'
import path from 'node:path'

/** Native glob activation does not inspect Bridge MCP arguments (agy 1.5.21).
 * Feed matching rules to the next invocation in this conversation instead. */
export function antigravityToolRules(settingsDir: string, cwd: string, tool: string, args: unknown): string[] {
  if (!settingsDir || !args || typeof args !== 'object') return []
  const input = args as Record<string, unknown>
  const file = ['Read', 'Write', 'Edit'].includes(tool)
    ? input.file_path
    : tool === 'NotebookEdit'
      ? input.notebook_path
      : undefined
  if (typeof file !== 'string') return []
  const normalized = file.replaceAll('\\', '/')
  const absolute =
    normalized.startsWith('/') || /^[a-z]:\//i.test(normalized)
      ? normalized
      : `${cwd.replaceAll('\\', '/').replace(/\/$/, '')}/${normalized}`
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
    return rules
      .filter((rule) =>
        rule.patterns.some((pattern) => path.posix.matchesGlob(path.posix.normalize(absolute), pattern)),
      )
      .map((rule) => rule.body)
  })
}
