import 'reflect-metadata'
import * as mcp from './session-mcp-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { submitTextToSession } from './session-io'
import type { PtySession } from '../types/pty'
import { publishSubmission, replaySubmissionReceipts } from './submission-receipts'

import { restoreHistoryItem } from './message-file'
import { nativeMedia } from '../conversation/media'
import type { LogItem } from '../conversation/log-read'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})
async function session(engine: 'claude' | 'codex' | 'antigravity') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-message-test-'))
  roots.push(root)
  return {
    id: `message-${engine}`,
    state: 'running',
    engine,
    settingsDir: root,
    cwd: 'C:\\isolated-client-workspace',
    ws: { readyState: 3 },
    agentInput: { submit: vi.fn() },
    inputCount: 0,
    mcpCallCount: 0,
    lastActivityAt: new Date(),
  } as unknown as PtySession
}
// Wait for delivery itself. Timing out a poll while the file is still being
// written can race cleanup and deliver into the next test's mock workspace.
function delivered(active: PtySession, count = 1) {
  const done = Promise.withResolvers<void>()
  vi.mocked(active.agentInput!.submit).mockImplementation(() => {
    if (--count === 0) done.resolve()
  })
  return done.promise
}
const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

describe('long user messages use the session attachment store', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s receives a short full-file request, preserving the exact original',
    async (engine) => {
      const active = await session(engine)
      const original = 'Please review this document.\n' + 'строка 日本 café\r\n'.repeat(5000) + 'LAST-LINE-9c207\n'
      const done = delivered(active)
      submitTextToSession(active, original, 'long-message')
      await done
      expect(active.agentInput!.submit).toHaveBeenCalledOnce()
      const [input, , display] = vi.mocked(active.agentInput!.submit).mock.calls[0]!
      expect(Buffer.byteLength(input)).toBeLessThan(20480)
      expect(input).toContain('read full file')
      expect(input).toContain('until EOF')
      // A model that reads through a script must print the pages, not search them.
      expect(input).toContain('byte_limit 32768 and print the full text of every page')
      expect(input).toContain('Please review this document.')
      expect(display).toBe(original)
      const match = input.match(/File: (.+)\n/)
      expect(match).not.toBeNull()
      const file = match![1]!
      // The real desktop Read cannot see the bridge server's absolute path.
      expect(file).toMatch(/^bridge-upload:\/\/[a-f0-9]{64}$/)
      const result = (await mcp.sendMcpCall(active, 'Read', { file_path: file })) as { content: [{ text: string }] }
      const page = JSON.parse(result.content[0].text)
      expect(page.eof).toBe(true)
      const bytes = Buffer.from(page.text, 'utf8')
      expect(bytes.equals(Buffer.from(original, 'utf8'))).toBe(true)
      expect(digest(bytes)).toBe(digest(original))
      // The page size the request names for scripts covers the file without a gap.
      let text = ''
      for (let offset = 0, eof = false; !eof;) {
        const args = { file_path: file, byte_offset: offset, byte_limit: 32768 }
        const part = (await mcp.sendMcpCall(active, 'Read', args)) as { content: [{ text: string }] }
        const next = JSON.parse(part.content[0].text)
        text += next.text
        offset = next.next_byte_offset
        eof = next.eof
      }
      expect(text).toBe(original)
    },
  )

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s keeps the manifest when the process dies after the native row but before the receipt',
    async (engine) => {
      const active = await session(engine)
      vi.spyOn(process, 'cwd').mockReturnValue(active.settingsDir!)
      active.cliConversationId = 'native'
      const text = 'x'.repeat(20481)
      const upload = { path: '/photo.png', name: 'photo.png', ext: 'png' }
      const read = vi
        .spyOn(mcp, 'sendMcpCall')
        .mockResolvedValue({ content: [{ type: 'image', mimeType: 'image/png', data: 'eQ==' }] })
      const draft = { text, attachments: [upload] }
      const done = delivered(active)
      submitTextToSession(active, text, 'first', { original: draft })
      await done
      expect(active.agentInput!.submit).toHaveBeenCalledOnce()
      const content = vi.mocked(active.agentInput!.submit).mock.calls[0]![3]!().text
      const row: LogItem = {
        offset: 0,
        end: 1,
        entry: { type: 'user', engine, uuid: 'new-row', sessionId: 'native', message: { role: 'user', content } },
      }
      const restored = restoreHistoryItem(row, [active.settingsDir!])
      expect(restored.entry.message?.content).toBe(text)
      const readAttachment = vi.fn(async () => ({ type: 'base64' as const, media_type: 'image/png', data: 'eA==' }))
      const context = { log: '', conversationId: 'native', readAttachment }
      expect(JSON.stringify(await nativeMedia([restored], context))).toContain('eQ==')
      expect(read).toHaveBeenCalledOnce()
      expect(readAttachment).not.toHaveBeenCalled()
      const copy = { ...restored, entry: { ...restored.entry, uuid: 'quoted' } }
      expect(JSON.stringify(await nativeMedia([copy], context))).not.toContain('eQ==')
      await nativeMedia([{ ...restored, entry: { ...restored.entry, sessionId: 'another' } }], {
        ...context,
        conversationId: 'another',
      })
      expect(readAttachment).not.toHaveBeenCalled()
    },
  )

  it('uses UTF-8 bytes: exactly 20480 stays direct, one byte more becomes a file', async () => {
    const active = await session('claude')
    const boundary = 'é'.repeat(10240)
    submitTextToSession(active, boundary, 'boundary')
    expect(vi.mocked(active.agentInput!.submit).mock.calls[0]![0]).toBe(boundary)
    const done = delivered(active)
    submitTextToSession(active, boundary + '!', 'above-boundary')
    await done
    expect(active.agentInput!.submit).toHaveBeenCalledTimes(2)
    expect(vi.mocked(active.agentInput!.submit).mock.calls[1]![0]).toContain('read full file')
  })

  it('keeps originals and the file badge in addressed receipts and reconnect replay', async () => {
    const active = await session('claude')
    const frames: Record<string, unknown>[] = []
    active.ws = {
      readyState: 1,
      bufferedAmount: 0,
      send: (frame: string) => frames.push(JSON.parse(frame)),
    } as unknown as PtySession['ws']
    const original = 'Original user message\n'.repeat(2000)
    const done = delivered(active)
    submitTextToSession(active, original, 'receipt')
    await done
    expect(active.agentInput!.submit).toHaveBeenCalledOnce()
    const input = vi.mocked(active.agentInput!.submit).mock.calls[0]![0]
    publishSubmission(active, { id: 'receipt', text: input, state: 'read' })
    expect(frames.at(-1)).toMatchObject({ text: original, sentAsFile: true, state: 'read' })
    replaySubmissionReceipts(active)
    expect(frames.at(-1)).toMatchObject({ text: original, sentAsFile: true, snapshot: true })
  })

  it('restores the original draft if saving fails, without delivering a partial message', async () => {
    const active = await session('antigravity')
    const refused = Promise.withResolvers<void>()
    const frames: Record<string, unknown>[] = []
    active.ws = {
      readyState: 1,
      bufferedAmount: 0,
      send: (frame: string) => {
        frames.push(JSON.parse(frame))
        if (frames.at(-1)?.rejected) refused.resolve()
      },
    } as unknown as PtySession['ws']
    await fs.writeFile(path.join(active.settingsDir!, '.bridge-uploads'), 'not a directory')
    const original = 'Keep every character.\r\n'.repeat(2000)
    const draft = { text: original, attachments: [] }
    submitTextToSession(active, original, 'failed-save', { original: draft })
    await refused.promise
    expect(frames.at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
    expect(frames.at(-1)).toMatchObject({ text: original, restore: draft })
    expect(frames.at(-1)!.warning).toContain('could not save the complete message file')
    expect(active.agentInput!.submit).not.toHaveBeenCalled()
    expect(frames.at(-1)!.sentAsFile).toBeUndefined()
  })

  it('preserves ordering and suppresses a retransmission while publishing the file', async () => {
    const active = await session('codex')
    const original = 'first message\n'.repeat(2000)
    const done = delivered(active, 2)
    submitTextToSession(active, original, 'first')
    submitTextToSession(active, 'second message', 'second')
    submitTextToSession(active, original, 'first')
    await done
    expect(active.agentInput!.submit).toHaveBeenCalledTimes(2)
    expect(vi.mocked(active.agentInput!.submit).mock.calls.map((call) => call[2])).toEqual([original, 'second message'])
    expect(await fs.readdir(path.join(active.settingsDir!, '.bridge-uploads'))).toHaveLength(1)
  })

  it('keeps slash commands on their native command path', async () => {
    const active = await session('claude')
    const command = '/compact ' + 'command argument '.repeat(2000)
    submitTextToSession(active, command, 'command')
    expect(vi.mocked(active.agentInput!.submit).mock.calls[0]![0]).toBe(command)
    await expect(fs.stat(path.join(active.settingsDir!, '.bridge-uploads'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
