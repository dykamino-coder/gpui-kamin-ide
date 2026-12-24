import 'reflect-metadata'
import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { prepareMessageFile } from './message-file'
import { sendMcpCall, pendingMcpCalls } from './session-mcp-call'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})
async function fixture(text = 'original\r\n日本 café\n'.repeat(30_000)) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-upload-read-'))
  roots.push(root)
  const prompt = await prepareMessageFile(root, text)
  const uri = /File: (.+)\n/.exec(prompt)![1]!
  const session = {
    id: 'remote-client',
    conversation: { dir: root },
    settingsDir: 'unrelated-server-root',
    cwd: 'C:\\client-workspace',
    ws: { readyState: 3 },
    mcpCallCount: 0,
    inputCount: 0,
  } as unknown as PtySession
  const read = async (input = {}) => {
    const result = (await sendMcpCall(session, 'Read', { file_path: uri, ...input })) as { content: [{ text: string }] }
    return JSON.parse(result.content[0].text)
  }
  const committed = path.join(root, '.bridge-uploads', (await fs.readdir(path.join(root, '.bridge-uploads')))[0]!)
  return { root, committed, session, read, uri, text }
}

it('reads all UTF-8 bytes across bounded pages without client access or line truncation', async () => {
  const { read, text } = await fixture('日本é'.repeat(70_000) + '\nLAST-LINE\r\n')
  let offset = 0
  let received = ''
  let pages = 0
  for (;;) {
    const page = await read({ byte_offset: offset, byte_limit: 65_537 })
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(65_537)
    expect(page.byte_offset).toBe(offset)
    received += page.text
    offset = page.next_byte_offset
    pages++
    if (page.eof) break
    expect(offset).toBeGreaterThan(page.byte_offset)
  }
  expect(pages).toBeGreaterThan(1)
  expect(received).toBe(text)
  expect(createHash('sha256').update(received).digest('hex')).toBe(createHash('sha256').update(text).digest('hex'))
  expect(pendingMcpCalls.size).toBe(0)
})

it('rejects invalid ranges, line truncation options and split UTF-8 offsets', async () => {
  const { read, text } = await fixture('日本é')
  for (const input of [
    { byte_offset: -1 },
    { byte_offset: 1 },
    { byte_offset: text.length + 100 },
    { byte_limit: 0 },
    { byte_limit: 1 },
    { byte_limit: 262145 },
    { byte_offset: 0.5 },
    { limit: 20 },
  ])
    await expect(read(input)).rejects.toThrow()
  expect(await read({ byte_offset: Buffer.byteLength(text) })).toMatchObject({ eof: true, text: '' })
})

it('scopes uploads to the active conversation and rejects paths or corrupt bytes', async () => {
  const { session, uri, read, committed } = await fixture('original text')
  const other = { ...session, conversation: undefined, settingsDir: 'missing-own-root' } as PtySession
  await expect(sendMcpCall(other, 'Read', { file_path: uri })).rejects.toThrow()
  await expect(read({ file_path: 'bridge-upload://../../private.txt' })).rejects.toThrow('Invalid Bridge upload URI')
  const { name } = JSON.parse(await fs.readFile(path.join(committed, 'result.json'), 'utf8'))
  expect(name).toMatch(/^message-\d+\.md$/)
  await fs.writeFile(path.join(committed, 'payload', name), 'tampered text')
  await expect(read()).rejects.toThrow('digest mismatch')
})

it('does not expose a symlinked payload or commit record', async () => {
  const { read, committed } = await fixture()
  const payload = path.join(committed, 'payload')
  const saved = path.join(committed, 'saved')
  await fs.rename(payload, saved)
  await fs.symlink(saved, payload, 'junction')
  await expect(read()).rejects.toThrow('Invalid message upload directory')
})
