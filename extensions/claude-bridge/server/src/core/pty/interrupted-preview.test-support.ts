// Shutdown schedules with deliberately different native and streamed tails.
import 'reflect-metadata'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { RenderModels, type ChatRow } from '@kamin/bridge-client/chat-view'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { bindRequest, questionAtDispatch } from './interrupted-preview'
import { streamEntry as deliver } from './stream-delivery'
import { withBridgeNotices } from './restart-notice'
import { readLogEntries } from '../conversation/log-read'
export function streamEntry<T extends Parameters<typeof deliver>[1]>(s: PtySession, entry: T, content: string) {
  deliver(s, entry, false, bindRequest(questionAtDispatch(s), { role: 'user', content }))
}
export const prompt = (uuid: string, parentUuid: string | null, content: string) => ({
  type: 'user',
  uuid,
  parentUuid,
  sessionId: 'native',
  message: { role: 'user', content },
})
export const reply = (
  uuid: string,
  parentUuid: string | null,
  text: string,
  stop_reason: string | null = null,
  id = 'msg_live',
) => ({
  type: 'assistant',
  uuid,
  parentUuid,
  sessionId: 'native',
  message: { role: 'assistant', id, model: 'fixture', content: [{ type: 'text', text }] as unknown[], stop_reason },
})
export const prior = () => line(prompt('p', null, 'prior')) + line(reply('a', 'p', 'whole', 'end_turn', 'msg_old'))
export function start() {
  const dir = tmp()
  const file = join(dir, 'native.jsonl')
  fs.writeFileSync(file, prior() + line(prompt('q', 'a', 'ONE')))
  return { s: sessionAt(dir, file), file }
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
export function tmp() {
  const dir = fs.mkdtempSync(join(tmpdir(), 'cut-'))
  dirs.push(dir)
  return dir
}
export const line = (row: unknown) => JSON.stringify(row) + '\n'
export const read = (file: string): JsonlEntry[] =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((s) => JSON.parse(s))
export const sessionAt = (dir: string, file: string) =>
  ({
    id: 'session',
    cliConversationId: 'native',
    settingsDir: dir,
    ws: { readyState: 1, bufferedAmount: 0, send() {} },
    jsonlWatcher: { getFilePath: () => file },
  }) as unknown as PtySession
/** The rows with the places the journal's readers give them. */
export const stored = (file: string) => readLogEntries(file).map(({ entry, offset }) => ({ ...entry, _pos: offset }))
export function visible(file: string) {
  const rows = withBridgeNotices(file, stored(file)) as ChatRow[]
  return new RenderModels().get('new', rows, [], 0, 1).visibleMerged
}
export function prose(rows: ChatRow[]) {
  return rows
    .filter((r) => r.type === 'assistant')
    .map((r) => {
      const c = r.message?.content
      return typeof c === 'string' ? c : c?.map((b) => (b.type === 'text' ? b.text : '')).join('')
    })
    .join('')
}
