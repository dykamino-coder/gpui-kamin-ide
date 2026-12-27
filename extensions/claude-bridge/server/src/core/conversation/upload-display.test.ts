import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { promptDisplayText } from '@kamin/bridge-submissions'
import { CodexConsoleRenderer } from '../codex/console-render'
import { recentConsoleMessages } from '../codex/console-history'
import { withContextBlock, withLeadingContextBlock } from '../engine/context-block'
import { entryPieces } from '../engine/transcript-pieces'
import { renderBody, searchableText } from '../project-sessions/render'
import { promptProjection } from '../pty/attachment-rows'
import { promptTitle } from '../pty/session-title'
import { uploadContext } from './upload-manifest'

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s omits signed uploads from displayed history',
  async (engine) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'display-uploads-'))
    try {
      const log = path.join(dir, 'history')
      const typed = 'Describe the photo'
      const block = uploadContext('chat', undefined, 'send', [
        { name: 'secret.png', path: '/workspace/secret.png', ext: 'png' },
      ])!
      for (const sign of [withContextBlock, withLeadingContextBlock]) {
        const text = sign(typed, block)
        expect(text).toContain('Bridge uploads v1')
        for (const content of [text, [{ type: 'text' as const, text }]]) {
          const row = {
            type: 'user' as const,
            engine,
            uuid: 'row',
            sessionId: 'chat',
            timestamp: new Date().toISOString(),
            message: { role: 'user' as const, content },
          }
          const visible = promptProjection(dir)(row)
          expect(visible.message?.content).toEqual(
            typeof content === 'string' ? typed : [{ type: 'text', text: typed }],
          )
          expect(row.message.content).toEqual(content)
          expect(promptDisplayText(text)).toBe(typed)
          expect(promptTitle(row)).toBe(typed)
          expect(searchableText(row, 'user').trim()).toBe(typed)
          expect(renderBody(row, 'user', { detail: 'full', includeTools: true, includeThinking: true }).trim()).toBe(
            typed,
          )
          expect(entryPieces(row, new Map(), null)[0]?.text).toBe(typed)
          fs.writeFileSync(log, JSON.stringify(row) + '\n')
          const history = await recentConsoleMessages(log, null)
          const live = new CodexConsoleRenderer().render({
            kind: 'message.user',
            id: 'row',
            turnId: 'turn',
            threadId: 'chat',
            at: 1,
            text,
          })
          for (const view of [history, live]) {
            expect(view).toContain(typed)
            expect(view).not.toMatch(/secret.png|Bridge uploads|bridge-context/)
          }
        }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)
