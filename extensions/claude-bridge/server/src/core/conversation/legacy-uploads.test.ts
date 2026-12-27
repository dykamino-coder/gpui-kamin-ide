import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { nativeMedia } from './media'
import type { LogItem } from './log-read'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s switches a legacy picture only with one exact prompt in the complete journal',
  async (engine) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-evidence-'))
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      const file = '/work/only.png'
      const content = 'request\n' + file
      const log = path.join(dir, 'log')
      const row: LogItem = {
        offset: 0,
        end: 1,
        entry: { type: 'user', engine, uuid: 'one', sessionId: 'native', message: { role: 'user', content } },
      }
      const save = (owner: string, upload: string) => {
        const d = path.join(dir, 'data', 'submission-attachments', digest(engine + '\0' + owner))
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, digest(content) + '.json'), JSON.stringify([upload]))
      }
      const readAttachment = vi.fn(async () => ({
        type: 'base64' as const,
        media_type: 'image/png',
        data: 'iVBORw0KGgo=',
      }))
      const context = { log, conversationId: 'shared', readAttachment }
      const first = JSON.stringify(row.entry) + '\n'
      fs.writeFileSync(log, first)
      save('elsewhere', file)
      await nativeMedia([row], context)
      save('native', '/work/only.p')
      await nativeMedia([row], context)
      save('native', file)
      fs.appendFileSync(log, JSON.stringify({ ...row.entry, uuid: 'another' }) + '\n')
      await nativeMedia([row], context)
      fs.writeFileSync(log, first + '{torn')
      await nativeMedia([row], context)
      expect(readAttachment).not.toHaveBeenCalled()
      fs.writeFileSync(log, first)
      const result = await nativeMedia([row], context)
      expect(readAttachment).toHaveBeenCalledExactlyOnceWith(file)
      expect(result[0]?.entry.message?.content).toMatchObject([{ type: 'text' }, { type: 'image' }])
    } finally {
      cwd.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)
