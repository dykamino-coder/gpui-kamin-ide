import 'reflect-metadata'
import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { prepareMessageFile, restoreMessageFileEntry } from './message-file'
import { readServerAttachment } from './attachment-read'
import { transcriptFrames } from './session-jsonl-wiring'
import { previewHistory } from './session-history-preview'
import { extractTranscriptTitle } from './session-title'
import { deriveSessionTitle, deriveSessionTitleAsync, transcriptTitleAsync } from './session-rename'
import { prepareDelivery } from '../conversation/prepare-delivery'
import { handoffFromLog } from '../engine/digest-handoff'
import { resetDigestsForTests } from '../engine/transcript-digest'
import { manifestPath } from '../conversation/manifest'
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

it('restores the original native upload on unified replay after a switch and switch back', async () => {
  const { root, original, input, entry } = await fixture()
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-message-unified-'))
  roots.push(dir)
  const frames = transcriptFrames('claude', true, 'message-session', dir)
  const session = { conversation: { dir } } as PtySession
  const file_path = /File: (.+)\n/.exec(input)![1]!
  const read = () => readServerAttachment(session, { file_path })
  expect(read).toThrow()
  expect(frames.entries([entry], true, null).entries[0]).not.toHaveProperty('sentAsFile')
  for (const active of [1, 0]) {
    await fs.writeFile(
      manifestPath(dir),
      JSON.stringify({
        id: 'message-session',
        version: 1,
        dir,
        active,
        segments: [
          { settingsDir: root, engine: 'codex' },
          { settingsDir: dir, engine: 'claude' },
        ],
      }),
    )
    expect(JSON.parse(read()!.content[0]!.text)).toMatchObject({ text: original, eof: true })
    expect(frames.entries([entry], true, null).entries[0]).toMatchObject({
      sentAsFile: true,
      message: { content: [{ type: 'text', text: original }] },
    })
  }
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
    const frames: { type: string; entries: unknown[] }[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) }
    const preview = previewHistory({
      ws: ws as unknown as Parameters<typeof previewHistory>[0]['ws'],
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

it('recognizes exact receipts from before the code-mode reading hint', async () => {
  const { root, input, original, entry } = await fixture()
  const old = input.replace(
    /This is the user's message to you,[\s\S]*?(?=The file contains the complete user message)/,
    '',
  )
  expect(old).not.toBe(input)
  for (const prompt of [old, old.replace('Bridge Read before', 'Bridge Read (mcp__user-tools__Read) before')]) {
    const legacy = { ...entry, message: { content: [{ type: 'text' as const, text: prompt }] } }
    expect(restoreMessageFileEntry(legacy, root).message?.content).toEqual([{ type: 'text', text: original }])
  }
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
  const pictured = {
    ...queued,
    attachment: { ...queued.attachment, prompt: [{ type: 'text' as const, text: input }, image] },
  }
  expect(restoreMessageFileEntry(pictured, root).attachment?.prompt).toEqual([{ type: 'text', text: original }, image])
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

it('uses an engine-neutral Read instruction and restores older Claude-specific prompts', async () => {
  const { root, original, input, entry } = await fixture()
  expect(input).not.toContain('mcp__user-tools__')
  const legacy = input.replace('with Bridge Read before', 'with Bridge Read (mcp__user-tools__Read) before')
  expect(restoreMessageFileEntry({ ...entry, message: { content: legacy } }, root).message?.content).toBe(original)
})

it('keeps uploads out of the shared digest and restores a file even before the final newline', async () => {
  const { root, entry } = await fixture()
  const source = { conversationId: 'msg', engine: 'codex' as const, target: 'claude' as const, model: null }
  const file = path.join(root, 'history.jsonl')
  const scoped = { ...source, messageFileRoots: [root] }
  await fs.writeFile(file, JSON.stringify(entry))
  try {
    expect((await handoffFromLog(file, scoped))?.text).toContain('LAST-ENTRY')
    await fs.appendFile(file, '\n')
    expect((await handoffFromLog(file, scoped))?.text).toContain('LAST-ENTRY')
    resetDigestsForTests()
    expect((await handoffFromLog(file, scoped))?.text).toContain('LAST-ENTRY')
    expect((await handoffFromLog(file, source))?.text).not.toContain('LAST-ENTRY')
  } finally {
    resetDigestsForTests()
  }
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
