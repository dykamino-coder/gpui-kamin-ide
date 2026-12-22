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
