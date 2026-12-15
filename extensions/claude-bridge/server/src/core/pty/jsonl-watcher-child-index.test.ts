import { afterEach, expect, it } from 'vitest'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import type { JsonlEntry, JsonlStatus } from '../../shared/jsonl-types'
import type { SegmentIndex } from './segment-index'

// A paged reader streams only the child transcript it opened, so a child that
// a child started used to reach the Agents panel only once its parent's chat was
// opened. The session's child index reaches it whatever is open.

const watchers: JsonlWatcher[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const w of watchers.splice(0)) w.stop()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

const line = (row: object) => JSON.stringify(row) + '\n'
const spawn = (call: string) =>
  line({
    type: 'assistant',
    uuid: call,
    message: { content: [{ type: 'tool_use', name: 'Agent', id: call, input: {} }] },
  })
const launched = (call: string, child: string) =>
  line({
    type: 'user',
    uuid: call + '-r',
    message: { content: [{ type: 'tool_result', tool_use_id: call, asyncAgentId: child, content: 'launched' }] },
  })

it('sends every child at any depth with the segment index, with no child reader open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-child-index-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await writeFile(file, spawn('call-c') + launched('call-c', 'c'))
  const agents = join(dir, 'conv', 'subagents')
  await mkdir(agents, { recursive: true })
  const child = async (id: string, rows: string) => {
    await writeFile(join(agents, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'worker' }))
    await writeFile(join(agents, `agent-${id}.jsonl`), rows)
  }
  await child(
    'c',
    line({ type: 'assistant', message: { model: 'gpt-6.3-astra', content: 'x' } }) +
      spawn('call-g') +
      launched('call-g', 'g'),
  )
  await child('g', line({ type: 'assistant', message: { model: 'gpt-6.3-astra', content: 'y' } }))
  const statuses: JsonlStatus[] = []
  const deliveries: JsonlEntry[][] = []
  const w = new JsonlWatcher(
    Date.now(),
    () => true,
    (s) => statuses.push(s),
    undefined,
    undefined,
    undefined,
    (_name, rows) => {
      deliveries.push(rows)
      return true
    },
    undefined,
    undefined,
    undefined,
    { mode: 'paged' },
  )
  watchers.push(w)
  Object.assign(w, { filePath: file, slugDir: dir })
  w.replayAll({ mode: 'paged' })
  const children = () =>
    statuses
      .map((s) => (s.segmentIndex as SegmentIndex | undefined)?.childAgents)
      .filter(Boolean)
      .at(-1)
  await expect.poll(() => statuses.some((s) => s.segmentIndex)).toBe(true)
  await w.scanSubagents()
  await expect
    .poll(() => children()?.map((r) => [r.id, r.parent, r.state]))
    .toEqual([
      ['c', null, 'running'],
      ['g', 'c', 'running'],
    ])
  // A grandchild ends: its parent's journal says so, and the index follows.
  await appendFile(
    join(agents, 'agent-c.jsonl'),
    line({ type: 'system', subtype: 'task_notification', task_id: 'g', status: 'completed' }),
  )
  await w.scanSubagents()
  await expect.poll(() => children()?.find((r) => r.id === 'g')?.state).toBe('completed')
  expect(deliveries).toEqual([])
})
