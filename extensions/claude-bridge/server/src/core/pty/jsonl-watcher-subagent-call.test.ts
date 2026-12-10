import { afterEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import type { JsonlEntry } from '../../shared/jsonl-types'

// The Agents panel opens a running foreground subagent before its result names
// its file: it selects it by the Agent call (toolu_…). The CLI writes that call
// id into the subagent's .meta.json (toolUseId); the server resolves the file
// from it and stamps the call on what it sends, so the panel links the file to
// the agent even when two agents of one type run in parallel.

const watchers: JsonlWatcher[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const w of watchers.splice(0)) w.stop()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

const record = (agentId: string, uuid: string) =>
  `${JSON.stringify({ type: 'assistant', isSidechain: true, agentId, uuid, message: { content: uuid } })}\n`

async function pagedWatcher() {
  const dir = await mkdtemp(join(tmpdir(), 'paged-agent-call-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await writeFile(file, `${JSON.stringify({ type: 'user', uuid: 'main' })}\n`)
  const agentsDir = join(dir, 'conv', 'subagents')
  await mkdir(agentsDir, { recursive: true })
  const deliveries: Array<{ name: string; id?: string; rows: JsonlEntry[] }> = []
  const w = new JsonlWatcher(
    Date.now(),
    () => true,
    () => {},
    undefined,
    undefined,
    undefined,
    (name, rows, id) => {
      deliveries.push({ name, id, rows })
      return true
    },
    undefined,
    undefined,
    undefined,
    { mode: 'paged' },
  )
  watchers.push(w)
  Object.assign(w, { filePath: file, slugDir: dir })
  const agent = async (id: string, call: string) => {
    await writeFile(
      join(agentsDir, `agent-${id}.meta.json`),
      JSON.stringify({ agentType: 'general-purpose', description: id, toolUseId: call }),
    )
    await writeFile(join(agentsDir, `agent-${id}.jsonl`), record(id, `${id}-1`) + record(id, `${id}-2`))
  }
  return { w, deliveries, agent }
}

it('streams a running subagent selected by its Agent call, once the CLI has written its file', async () => {
  const { w, deliveries, agent } = await pagedWatcher()
  w.selectSubagent('toolu_018uVDRPargEPowFavWeoK4c')
  await w.scanSubagents()
  expect(deliveries).toHaveLength(0)

  await agent('af475431606b163a2', 'toolu_01EN22zVLBKbiqVDJ9UrCVEn')
  await agent('a4799b980839466df', 'toolu_018uVDRPargEPowFavWeoK4c')
  await w.scanSubagents()
  await expect.poll(() => deliveries.length).toBeGreaterThan(0)
  expect(deliveries.every((d) => d.id === 'agent-a4799b980839466df' && d.name === 'general-purpose')).toBe(true)
  const rows = deliveries.flatMap((d) => d.rows)
  expect(rows.map((r) => r.uuid)).toEqual(['a4799b980839466df-1', 'a4799b980839466df-2'])
  expect(rows.every((r) => (r as { _toolUseId?: string })._toolUseId === 'toolu_018uVDRPargEPowFavWeoK4c')).toBe(true)

  // The reader then names the same file by its id: it keeps streaming, no replay.
  const watching = (w as unknown as { subagentWatchers: Map<string, unknown> }).subagentWatchers
  const before = [...watching.values()]
  w.selectSubagent('a4799b980839466df')
  await w.scanSubagents()
  expect([...watching.values()]).toEqual(before)
  expect(deliveries.flatMap((d) => d.rows)).toHaveLength(2)
})

it('stamps the Agent call on a subagent selected by its file id', async () => {
  const { w, deliveries, agent } = await pagedWatcher()
  await agent('af475431606b163a2', 'toolu_01EN22zVLBKbiqVDJ9UrCVEn')
  w.selectSubagent('af475431606b163a2')
  await expect.poll(() => deliveries.length).toBeGreaterThan(0)
  expect(
    deliveries
      .flatMap((d) => d.rows)
      .every((r) => (r as { _toolUseId?: string })._toolUseId === 'toolu_01EN22zVLBKbiqVDJ9UrCVEn'),
  ).toBe(true)
})
