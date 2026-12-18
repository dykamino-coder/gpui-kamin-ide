import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { AntigravityChildTranscript } from './antigravity-child-transcript'
import { subagentTranscriptPath } from './subagent-transcript-path'

it('publishes incremental child messages only after verifying sender and conversation', async () => {
  const dir = fs.realpathSync(testDirectorySync(path.join(os.tmpdir(), 'agy-reader-')))
  try {
    const parent = randomUUID(),
      child = randomUUID()
    const file = (id: string) => path.join(dir, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
    const log = file(child)
    fs.mkdirSync(path.dirname(log), { recursive: true })
    const owner = { input: file(parent), output: path.join(dir, parent + '.jsonl') }
    const projection = new AntigravityChildTranscript(owner, parent, child, 'reviewer')
    const first = (sender: string) =>
      JSON.stringify({
        status: 'DONE',
        step_index: 0,
        type: 'SYSTEM_MESSAGE',
        source: 'SYSTEM',
        content:
          '<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=' +
          sender +
          ' priority=HIGH content=Review sender=' +
          parent +
          ' priority=HIGH',
      }) + '\n'
    fs.writeFileSync(log, first(randomUUID()))
    projection.update()
    await setImmediate()
    expect(await subagentTranscriptPath(owner.output, child)).toBeNull()
    fs.writeFileSync(log, first(parent))
    const add = (index: number, content: string) =>
      fs.appendFileSync(
        log,
        JSON.stringify({ step_index: index, type: 'PLANNER_RESPONSE', status: 'DONE', content }) + '\n',
      )
    add(1, 'First')
    projection.update()
    projection.update()
    await setImmediate()
    const published = await subagentTranscriptPath(owner.output, child)
    expect(published).toBeTruthy()
    expect(fs.readFileSync(published!, 'utf8')).toContain('First')
    add(2, 'CHILDREADY')
    projection.update(true)
    await setImmediate()
    const text = fs.readFileSync(published!, 'utf8')
    expect(text.match(/First/g)).toHaveLength(1)
    expect(text.match(/CHILDREADY/g)).toHaveLength(1)
    expect(fs.existsSync(owner.output)).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
