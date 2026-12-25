import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import type { PtySession } from '../src/core/types/pty'
import type { Call } from './workspace-tools'

type Post = (method: string, params: unknown, id: number) => Promise<Response>

/** Exercise real sync and component reads. Only the gateway engine selector
 * changes here, the isolated CLI fixture remains synthetic throughout. */
export async function verifyCatalog(home: string, session: PtySession, post: Post, call: Call) {
  let id = 2000
  async function tools() {
    const response = await post('tools/list', {}, id++)
    const payload = (await response.json()) as { result: { tools: { name: string }[] } }
    return payload.result.tools.map((tool) => tool.name)
  }
  const root = path.join(home, '.kbridge', 'skills')
  function seed(name: string, value: string) {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\ndescription: ' + value + '\n---\nBODY-' + value)
  }
  const original = session.engine
  try {
    session.engine = 'claude'
    const native = await tools()
    expect(native).not.toContain('ToolSearch')
    expect(native).not.toContain('ListWorkspaceSkills')
    for (let i = 0; i < 32; i++) seed('item-' + i, 'sample-' + i)
    const samples: number[] = []
    let old = ''
    for (const engine of ['codex', 'antigravity'] as const) {
      session.engine = engine
      const names = await tools()
      expect(names).not.toContain('ToolSearch')
      expect(names.filter((name) => name === 'ListWorkspaceSkills')).toHaveLength(1)
      for (let i = 0; i < 4; i++) {
        const label = engine + '-' + i
        seed('edited', label)
        const start = performance.now()
        const result = await call(id++, 'ListWorkspaceSkills', {})
        samples.push(performance.now() - start)
        expect(result.isError).not.toBe(true)
        const text = result.content[0]!.text
        expect(text).not.toContain('BODY-')
        const catalog = JSON.parse(text)
        expect(catalog.skills, JSON.stringify(catalog.incomplete)).toHaveLength(33)
        const entry = catalog.skills.find((skill: { name: string }) => skill.name === 'edited')
        expect(entry.description).toBe(label)
        expect(entry.file_path).toMatch(/^bridge-component:\/\//)
        if (!old) old = entry.file_path
        const read = await call(id++, 'Read', { file_path: entry.file_path })
        expect(read.content[0]!.text).toContain('BODY-' + label)
      }
    }
    const previous = await call(id++, 'Read', { file_path: old })
    expect(previous.content[0]!.text).toContain('BODY-codex-0')
    const invalid = await call(id++, 'ListWorkspaceSkills', { unexpected: true })
    expect(invalid.isError).toBe(true)
    console.log(JSON.stringify({ name: 'ListWorkspaceSkills', samples }))
  } finally {
    session.engine = original
  }
}
