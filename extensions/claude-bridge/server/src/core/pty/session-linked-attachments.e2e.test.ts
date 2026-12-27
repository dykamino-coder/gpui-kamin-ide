import { chat, connect, ENGINES, say, switchTo, type HostClient } from './session-three-engines.test-support'
import { expect, it, vi } from 'vitest'
import { text } from '../../../test-support/session-client'
import { endTestSessions } from '../../../test-support/end-sessions'

const attachments = ['Папка отчётов', 'первый файл.txt', 'второй файл.md'].map((name, i) => ({
  name,
  path: 'C:\\drop\\' + name,
  ext: ['/', 'txt', 'md'][i]!,
}))
const prompt = 'List the names'
const data = [prompt, ...attachments.map((a) => a.path)].join('\n')

it.each(ENGINES)(
  '%s keeps attachment chips only on the dropped copy of identical text',
  async (engine) => {
    vi.stubEnv('BRIDGE_FAKE_CLI_RECORD_INPUT', '1')
    const writer = await chat(engine, '')
    for (const [submissionId, original] of [
      ['drop', { text: prompt, attachments }],
      ['typed', undefined],
    ] as const) {
      const from = writer.frames.length
      writer.send({
        type: 'session:submitText',
        data,
        submissionId,
        ...(original && { submissionContext: { original } }),
      })
      await writer.next(
        (f) => f.type === 'jsonl:entries' && f.entries.some((e: { type: string }) => e.type === 'assistant'),
        30_000,
        from,
      )
    }
    const { conversationId } = await writer.next((f) => f.type === 'session:conversation-id')
    await endTestSessions()
    writer.close()

    const reader = await connect()
    reader.send({
      type: 'session:resume',
      token: 'tok-a',
      protocolVersion: 1,
      cwd: '',
      conversationId,
      noSpawnOnNotFound: true,
      startAsleep: true,
      history: { mode: 'paged' },
    })
    await reader.next((f) => f.type === 'jsonl:status' && f.segmentIndex, 30_000)
    for (const client of [writer, reader]) {
      const rows = client.entries().filter((e) => e.type === 'user')
      expect(rows.map((row) => text(row).replaceAll('\r\n', '\n'))).toEqual([data, data])
      expect(rows.map((row) => row.attachmentKinds)).toEqual([['folder', 'file', 'file'], undefined])
    }
    const second = reader.entries().filter((e) => e.type === 'user')[1]!
    reader.send({ type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true, beforePos: second._pos })
    const page = await reader.next((f) => f.type === 'jsonl:segment-response')
    expect(page.records.find((row: { type: string }) => row.type === 'user')?.attachmentKinds).toEqual([
      'folder',
      'file',
      'file',
    ])
    await endTestSessions()
    reader.close()
  },
  90_000,
)

async function linkedChat() {
  const client = await chat('codex', '')
  client.send({
    type: 'session:submitText',
    data,
    submissionId: 'linked',
    submissionContext: { original: { text: prompt, attachments } },
  })
  await client.entry((row) => row.type === 'assistant', 30_000)
  return client
}

async function reopened(client: HostClient, id: string) {
  await endTestSessions()
  client.close()
  const reader = await connect()
  reader.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '',
    conversationId: id,
    startAsleep: true,
    noSpawnOnNotFound: true,
    history: { mode: 'paged' },
  })
  const row = await reader.entry((e) => e.type === 'user' && text(e) === data, 30_000)
  expect(row.attachmentKinds).toEqual(['folder', 'file', 'file'])
  await endTestSessions()
  reader.close()
}

it('opens a fork with the same linked files as the original', async () => {
  const writer = await linkedChat()
  const { conversationId } = await writer.next((f) => f.type === 'session:conversation-id')
  const from = writer.frames.length
  await say(writer, '/branch', 'fork')
  const fork = await writer.next(
    (f) => f.type === 'session:conversation-id' && f.conversationId !== conversationId,
    20_000,
    from,
  )
  await reopened(writer, fork.conversationId)
}, 90_000)

it('keeps the initial segment attachments across an engine round trip', async () => {
  const writer = await linkedChat()
  await switchTo(writer, 'claude')
  await switchTo(writer, 'codex')
  const current = writer.frames.findLast((f) => f.type === 'session:conversation-id')!
  await reopened(writer, current.conversationId)
}, 90_000)
