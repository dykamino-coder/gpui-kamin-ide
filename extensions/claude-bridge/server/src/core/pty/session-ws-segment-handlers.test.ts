import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { prepareMessageFile } from './message-file'
import { handleJsonlSegmentRequest } from './session-ws-segment-handlers'
import type { SocketContext } from './session-ws-context'

const session = vi.hoisted(() => ({ settingsDir: '', jsonlWatcher: { getFilePath: (): string => '' } }))
vi.mock('./session-manager', () => ({ getSession: () => session }))

it('answers with the page when the session changes during the read, and asks to retry when the file does', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-page-answer-'))
  try {
    const file = path.join(root, 'conversation.jsonl')
    const row = JSON.stringify({ type: 'user', uuid: 'one', message: { role: 'user', content: 'one' } }) + '\n'
    await fs.writeFile(file, row)
    session.settingsDir = root
    const send = vi.fn()
    const ctx = {
      ws: { OPEN: 1, readyState: 1, send },
      authenticatedSessionId: null,
      storedTranscript: { reader: () => ({ getFilePath: () => file }), root },
      SEGMENT_RESPONSE_MAX_BYTES: 32000,
    } as unknown as { -readonly [K in keyof SocketContext]: SocketContext[K] }
    const beforePos = Buffer.byteLength(row)
    const ask = { type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true, beforePos } as const
    const answer = () => JSON.parse(send.mock.lastCall![0])

    // The chat's session starts while the file is read: the same file, so the same positions.
    session.jsonlWatcher.getFilePath = () => file
    const started = handleJsonlSegmentRequest(ctx, ask)
    ctx.authenticatedSessionId = 'test'
    ctx.storedTranscript = undefined
    await started
    expect(answer()).toMatchObject({ beforePos, records: [{ uuid: 'one' }] })

    // A compaction gives the chat another file: these positions are not in it.
    const compacted = handleJsonlSegmentRequest(ctx, ask)
    session.jsonlWatcher.getFilePath = () => file + '.next'
    await compacted
    expect(answer()).toMatchObject({ beforePos, records: [], unavailable: true })

    // A file that cannot be read.
    await handleJsonlSegmentRequest(ctx, ask)
    expect(answer()).toMatchObject({ beforePos, records: [], unavailable: true })
    expect(send).toHaveBeenCalledTimes(3)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('pages by raw position while charging expanded originals against the response limit', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-expanded-page-'))
  try {
    const file = path.join(root, 'conversation.jsonl')
    session.settingsDir = root
    session.jsonlWatcher.getFilePath = () => file
    const texts = ['one', 'two', 'three'].map((name) => name + 'я'.repeat(14000))
    let log = ''
    const offsets: number[] = []
    for (const [i, text] of texts.entries()) {
      offsets.push(Buffer.byteLength(log))
      const content = await prepareMessageFile(root, text)
      log +=
        JSON.stringify({
          type: 'user',
          uuid: String(i),
          timestamp: new Date(i).toISOString(),
          message: { role: 'user', content },
        }) + '\n'
    }
    await fs.writeFile(file, log)
    const send = vi.fn()
    const ctx = {
      ws: { OPEN: 1, readyState: 1, send },
      authenticatedSessionId: 'test',
      SEGMENT_RESPONSE_MAX_BYTES: 32000,
    } as unknown as SocketContext
    let beforePos = Buffer.byteLength(log)
    for (let i = 2; i >= 0; i--) {
      await handleJsonlSegmentRequest(ctx, {
        type: 'jsonl:segment-request',
        fromTs: '',
        toTs: '',
        paged: true,
        beforePos,
      })
      const page = JSON.parse(send.mock.lastCall![0])
      expect(page.records).toHaveLength(1)
      expect(page.records[0]).toMatchObject({ uuid: String(i), sentAsFile: true, message: { content: texts[i] } })
      expect(page.nextPos).toBe(offsets[i])
      beforePos = page.nextPos
    }
    await handleJsonlSegmentRequest(ctx, { type: 'jsonl:segment-request', fromTs: '', toTs: '' })
    const legacy = JSON.parse(send.mock.lastCall![0])
    expect(legacy.truncated).toBe(true)
    expect(legacy.records.map((row: { uuid: string }) => row.uuid)).toEqual(['0'])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
