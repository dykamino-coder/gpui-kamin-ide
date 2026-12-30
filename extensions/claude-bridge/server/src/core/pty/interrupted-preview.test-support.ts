// Shutdown schedules with deliberately different native and streamed tails.
import 'reflect-metadata'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { RenderModels, type ChatRow } from '@kamin/bridge-client/chat-view'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { withBridgeNotices } from './restart-notice'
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
export function visible(file: string) {
  const rows = withBridgeNotices(file, read(file)) as ChatRow[]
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
