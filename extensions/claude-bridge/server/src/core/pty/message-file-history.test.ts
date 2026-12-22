import 'reflect-metadata'
import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { prepareMessageFile, restoreMessageFileEntry } from './message-file'
import { transcriptFrames } from './session-jsonl-wiring'
import { previewHistory } from './session-history-preview'
import { extractTranscriptTitle } from './session-title'
import { deriveSessionTitle, deriveSessionTitleAsync, transcriptTitleAsync } from './session-rename'
import { prepareDelivery } from '../conversation/continuation'
import { computeProjectSlug } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-message-history-'))
  roots.push(root)
  // The title begins beyond the four-line preview. A title made from the
  // delivery request would instead begin with the service instruction.
  const original =
    '\n\n\n\nReview the complete shipping checklist.\n' + 'строка 日本 café\r\n'.repeat(5000) + 'LAST-ENTRY\n'
  const input = await prepareMessageFile(root, original)
  const entry: JsonlEntry = {
    type: 'user',
    uuid: 'long-message-row',
    timestamp: new Date(0).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: input }] },
  }
  return { root, original, input, entry }
}

it.each([false, true])('projects the full original and file badge in the feed (replay=%s)', async (replay) => {
  const { root, original, input, entry } = await fixture()
  const projected = transcriptFrames('claude', false, 'message-session', root).entries([entry], replay, null)
  expect(projected.entries[0]).toMatchObject({
    sentAsFile: true,
    message: { content: [{ type: 'text', text: original }] },
  })
  expect(entry.message?.content).toEqual([{ type: 'text', text: input }])
  expect(extractTranscriptTitle(projected.entries[0] as JsonlEntry)).toEqual({
    title: 'Review the complete shipping checklist',
    source: 'prompt',
  })
})

it('uses the original text for a reopened title and bare rename', async () => {
  const { root, entry } = await fixture()
  const directory = path.join(root, 'projects', computeProjectSlug(root))
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, 'message-session.jsonl'), JSON.stringify(entry) + '\n')
  const session = { settingsDir: root, cliConversationId: 'message-session' } as PtySession
  expect(deriveSessionTitle(session)).toBe('Review the complete shipping checklist')
  expect(await deriveSessionTitleAsync(session)).toBe('Review the complete shipping checklist')
  expect(await transcriptTitleAsync({ ...session, cliConversationId: null }, 'message-session')).toEqual({
    title: 'Review the complete shipping checklist',
    source: 'prompt',
  })
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  'cold %s history restores the original from its session upload',
  async (engine) => {
    const { root, original, entry } = await fixture()
    const file = path.join(root, 'native.jsonl')
    await fs.writeFile(file, JSON.stringify(entry) + '\n')
    const frames: { type: string; entries: JsonlEntry[] }[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) }
    const preview = previewHistory({
      ws: ws as unknown as PtySession['ws'] & object,
      sessionId: 'cold-session',
      engine,
      conversation: false,
      transcript: file,
      history: { mode: 'paged' },
      settingsDir: root,
    })
    await preview.done
    const replayed = frames.filter((frame) => frame.type === 'jsonl:entries').flatMap((frame) => frame.entries)
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toMatchObject({ sentAsFile: true, message: { content: [{ type: 'text', text: original }] } })
  },
)

it('reuses the exact atomic publication on concurrent and later retries', async () => {
  const { root, original, input } = await fixture()
  const again = await Promise.all([prepareMessageFile(root, original), prepareMessageFile(root, original)])
  expect(again).toEqual([input, input])
  expect(await fs.readdir(path.join(root, '.bridge-uploads'))).toHaveLength(1)
  const changed = await prepareMessageFile(root, original + '!')
  expect(changed).not.toBe(input)
  expect(await fs.readdir(path.join(root, '.bridge-uploads'))).toHaveLength(2)
})

it('restores native paste wrappers and queued-command rows while retaining images', async () => {
  const { root, original, input, entry } = await fixture()
  const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'AA==' } }
  const wrapped = {
    ...entry,
    message: {
      content: [
        { type: 'text' as const, text: `<pasted_content id="41">\n${input}\n</pasted_content id="41">` },
        image,
      ],
    },
  }
  expect(restoreMessageFileEntry(wrapped, root).message?.content).toEqual([{ type: 'text', text: original }, image])
  const queued: JsonlEntry = {
    ...entry,
    type: 'attachment',
    message: undefined,
    attachment: { type: 'queued_command', prompt: input },
  }
  expect(restoreMessageFileEntry(queued, root)).toMatchObject({ sentAsFile: true, attachment: { prompt: original } })
})

it('does not replace a user prompt or follow a transcript-supplied path without exact content proof', async () => {
  const { root, input, entry } = await fixture()
  const forged = { ...entry, message: { content: input.replace(/File: .+\n/, 'File: /untrusted/private.txt\n') } }
  expect(restoreMessageFileEntry(forged, root)).toBe(forged)
  expect(restoreMessageFileEntry(entry)).toBe(entry)
  const uploads = path.join(root, '.bridge-uploads')
  const committed = path.join(uploads, (await fs.readdir(uploads))[0]!)
  const { name } = JSON.parse(await fs.readFile(path.join(committed, 'result.json'), 'utf8'))
  const file = path.join(committed, 'payload', name)
  await fs.writeFile(file, 'changed content')
  expect(restoreMessageFileEntry(entry, root)).toBe(entry)
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  'restores complete native handoff text for %s without changing receipt offsets',
  async (target) => {
    const { root, original, input, entry } = await fixture()
    const item = { entry, offset: 17, end: 1234 }
    const delivery = prepareDelivery(
      null,
      [item],
      {
        conversationId: 'message-session',
        engine: 'codex',
        model: null,
        target,
        messageFileRoots: [path.join(root, 'unused'), root],
      },
      undefined,
    )
    expect(delivery.items).toHaveLength(1)
    expect(delivery.items[0]).toMatchObject({
      offset: 17,
      end: 1234,
      entry: { message: { content: [{ type: 'text', text: original }] } },
    })
    expect(entry.message?.content).toEqual([{ type: 'text', text: input }])
  },
)
