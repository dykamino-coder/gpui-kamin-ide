import { testDirectory } from '../../../test-support/test-directory.mts'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { OpeningAgentPreview } from './opening-agent-preview'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function fixture() {
  const root = await testDirectory(join(tmpdir(), 'opening-reader-'))
  dirs.push(root)
  const dir = join(root, 'native', 'subagents')
  await mkdir(dir, { recursive: true })
  for (const id of ['first', 'second']) {
    const rows = Array.from({ length: 215 }, (_, n) =>
      JSON.stringify({
        type: 'assistant',
        uuid: id + n,
        message: { role: 'assistant', content: 'ok' },
        toolUseResult: 'private',
      }),
    )
    await writeFile(join(dir, 'agent-' + id + '.jsonl'), rows.join('\n') + '\n{"torn":')
  }
  const send = vi.fn().mockReturnValue(true)
  const preview = new OpeningAgentPreview()
  const placement = {
    sessionId: 'qa',
    engine: 'codex' as const,
    conversation: true,
    transcript: join(root, 'merged.jsonl'),
    nativeTranscript: join(root, 'native.jsonl'),
    resumeNotFound: false,
  }
  return { send, preview, placement, dir }
}

it('reads just the selected native page before input is ready, without duplicate heavy fields', async () => {
  const { send, preview, placement } = await fixture()
  preview.begin(placement, send)
  await preview.select('agent-first')
  expect(send).toHaveBeenCalledTimes(1)
  const frame = send.mock.calls[0]![0]
  expect(frame).toMatchObject({ type: 'jsonl:subagent-entries', agentId: 'agent-first', sessionId: 'qa' })
  expect(frame.entries).toHaveLength(200)
  expect(frame.entries[0].uuid).toBe('first15')
  expect(frame.entries.at(-1).uuid).toBe('first214')
  expect(JSON.stringify(frame)).not.toContain('private')
})

it('drops stale reads on replacement, deselection and handover to the live watcher', async () => {
  const { send, preview, placement } = await fixture()
  preview.begin(placement, send)
  await Promise.all([preview.select('first'), preview.select('second')])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0]![0].agentId).toBe('agent-second')
  await Promise.all([preview.select('first'), preview.select(null)])
  const pending = preview.select('first')
  preview.stop()
  await pending
  expect(send).toHaveBeenCalledTimes(1)
})

it('skips only a recently delivered unchanged page and retries a refused frame', async () => {
  const { preview, send, placement, dir } = await fixture()
  preview.begin(placement, send)
  send.mockReturnValueOnce(false)
  await preview.select('first')
  await preview.select('first')
  expect(send).toHaveBeenCalledTimes(2)
  await preview.select(null)
  await preview.select('agent-first')
  expect(send).toHaveBeenCalledTimes(2)
  await writeFile(join(dir, 'agent-first.jsonl'), '{"type":"user","uuid":"updated","message":{"content":"new"}}\n')
  await preview.select('first')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ entries: [expect.objectContaining({ uuid: 'updated' })] }),
  )
  preview.begin({ ...placement, sessionId: 'other' }, send)
  await preview.select('first')
  expect(send).toHaveBeenCalledTimes(4)
})

it('opens a child by its launch call before the parent knows the file id', async () => {
  const { preview, send, placement, dir } = await fixture()
  preview.begin(placement, send)
  await writeFile(join(dir, 'agent-first.meta.json'), '{"agentType":"reader","toolUseId":"toolu_prior"}')
  await writeFile(join(dir, 'agent-second.meta.json'), '{"agentType":"reader","toolUseId":"toolu_live"}')
  await preview.select('toolu_live')
  expect(send).toHaveBeenCalledTimes(1)
  const frame = send.mock.calls[0]![0]
  expect(frame.agentId).toBe('agent-second')
  expect(frame.agentName).toBe('reader')
  expect(frame.entries[0]).toMatchObject({ _toolUseId: 'toolu_live', uuid: 'second15' })
  await preview.select('second')
  expect(send).toHaveBeenCalledTimes(1)
})

it('never guesses an owner or treats an unbound call as a file', async () => {
  const { send, preview, placement } = await fixture()
  await preview.select('first')
  preview.begin({ ...placement, resumeNotFound: true }, send)
  await preview.select('first')
  preview.begin({ ...placement, nativeTranscript: null }, send)
  await preview.select('first')
  preview.begin(placement, send)
  for (const id of ['../first', 'toolu_missing', 'missing', '']) await preview.select(id)
  expect(send).not.toHaveBeenCalled()
})
