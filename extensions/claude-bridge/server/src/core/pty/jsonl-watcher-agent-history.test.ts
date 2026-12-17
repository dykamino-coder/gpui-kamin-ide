import { testDirectory } from '../../../test-support/test-directory.mts'
import { expect, it } from 'vitest'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { fingerprintTranscript } from './jsonl-fingerprint'

it('replays a cold page with a proof and discards stale indexed agents on a mismatch', async () => {
  const dir = await testDirectory(join(tmpdir(), 'bridge-agent-history-'))
  const file = join(dir, 'main.jsonl')
  const entries: JsonlEntry[] = []
  const statuses: JsonlStatus[] = []
  const watcher = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      return true
    },
    (s) => statuses.push(s),
  )
  try {
    const history = (id: string) =>
      [
        { type: 'assistant', uuid: id, message: { content: [{ type: 'tool_use', name: 'Agent', id, input: {} }] } },
        {
          type: 'user',
          uuid: 'receipt',
          message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
        },
        ...Array.from({ length: 400 }, (_, i) => ({
          type: 'assistant',
          uuid: 'row-' + i,
          message: { content: 'later' },
        })),
      ]
        .map((row) => JSON.stringify(row) + '\n')
        .join('')
    await writeFile(file, history('first'))
    const fp = (await fingerprintTranscript(file))!
    const pageProof = { head: fp.head, pos: fp.size }
    Object.assign(watcher, { filePath: file })
    watcher.replayAll({ mode: 'paged', pageProof })
    const snapshot = () => JSON.stringify(statuses.filter((s) => s.segmentIndex))
    await expect.poll(snapshot).toContain('"first"')
    expect(entries).toHaveLength(200)
    expect(statuses.some((s) => s.compacted)).toBe(false)
    statuses.length = 0
    await writeFile(file, history('other'))
    watcher.replayAll({ mode: 'paged', pageProof })
    await expect.poll(snapshot).toContain('"other"')
    expect(snapshot()).not.toContain('"first"')
    expect(statuses.some((s) => s.compacted)).toBe(true)
    statuses.length = 0
    await writeFile(file, '')
    watcher.replayAll({ mode: 'paged', pageProof })
    await expect.poll(() => statuses.some((s) => s.replayComplete)).toBe(true)
    expect(statuses.some((s) => s.compacted)).toBe(true)
    expect(snapshot()).not.toContain('"other"')
  } finally {
    watcher.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
