import fs from 'node:fs'
import path from 'node:path'
import { stringify } from 'yaml'
import { engineDescriptor } from '../engine/engines'
import { parseUserFrontmatter } from '../user-frontmatter'

export type Metadata = Record<string, unknown>
export const record = (value: unknown): value is Metadata =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export function markdown(text: string, source: string): { meta: Metadata; body: string } {
  text = text.replaceAll('mcp__user-tools__', engineDescriptor('antigravity').mcpToolPrefix)
  return parseUserFrontmatter(text, source)
}

export function declaration(meta: Metadata, body: string): string {
  return `---\n${stringify(meta)}---\n${body}`
}

export function skillDeclaration(source: string, name: string): string {
  const { meta, body } = markdown(fs.readFileSync(source, 'utf8'), source)
  return declaration(
    {
      ...meta,
      name,
      description: description(meta, body, name),
      ...(meta['user-invocable'] === false ? { 'disable-slash-command': true } : {}),
    },
    body,
  )
}

export function description(meta: Metadata, body: string, name: string): string {
  return typeof meta.description === 'string' && meta.description.trim()
    ? meta.description
    : body
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.replace(/^#+\s*/, '')
        .slice(0, 240) || name
}

export function writeDeclaration(file: string, content: string): void {
  // Another component may already occupy a name on this path as a file (a
  // skill "review" without extension, a command "review"). That is a conflict
  // of these components, not a storage failure: report it as theirs.
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    let stat: fs.Stats | undefined
    try {
      stat = fs.statSync(dir)
    } catch {
      if (path.dirname(dir) === dir) break
      continue
    }
    if (!stat.isDirectory())
      throw new Error(
        `${path.basename(dir)} is already a file in this configuration; ${path.basename(file)} was not created`,
      )
    break
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory())
    throw new Error(`${path.basename(file)} is already a directory in this configuration`)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, content, { mode: 0o600 })
}
