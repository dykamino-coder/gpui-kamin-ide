import { withChat, storedRequests, receipt } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PromptFooter } from './prompt-footer'
import { antigravityInputGrammar } from './antigravity-permission-mode'

async function replayNativeFrame(frame: string) {
  const detector = new PromptFooter({ grammar: antigravityInputGrammar })
  const flush = () => new Promise<void>((resolve) => detector.screen.flush(resolve))
  try {
    detector.output('\x1b[H\x1b[2J' + frame)
    await flush()
    await new Promise((resolve) => setTimeout(resolve, 310))
    const handoff = Date.now()
    expect(detector.ready(handoff)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 1))
    detector.output(frame)
    await flush()
    await new Promise((resolve) => setTimeout(resolve, 310))
    expect(detector.ready(handoff)).toBe(true)
  } finally {
    detector.dispose()
  }
}

describe('Antigravity prompt after a model round trip', () => {
  it('keeps Low across process restarts and delivers after identical composer repaints', async () => {
    const { getSession } = await import('./session-core')
    const { engineModeChangeBlocker } = await import('./permission-modes')
    await withChat(
      { cwd: '/work/prompt-roundtrip', model: 'gemini-4-neon-low', effort: 'low' },
      async ({ client, sessionId }) => {
        let id = sessionId
        const idle = () =>
          expect.poll(() => engineModeChangeBlocker(getSession(id)!, 'plan'), { timeout: 60_000 }).toBeUndefined()
        const send = async (data: string, submissionId: string, push = false) => {
          const from = client.frames.length
          client.send({ type: 'session:submitText', data, submissionId })
          if (push) {
            await client.next(receipt(submissionId), 20_000, from)
            client.send({ type: 'session:submission-action', id: submissionId, action: 'push' })
          }
          await client.next(
            receipt(submissionId, (f) => f.state === 'read'),
            15_000,
            from,
          )
          await client.output(`turn-end ${data}`, from)
          await idle()
        }
        await client.next((f) => f.type === 'session:conversation-id')
        await idle()
        for (const family of ['gemini-4-carbon', 'gemini-4-neon']) {
          const from = client.frames.length
          client.send({ type: 'session:change-model', model: `${family}-high` })
          const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, from)
          id = restarted.sessionId
          expect(restarted).toMatchObject({ model: `${family}-low`, effort: 'low' })
          await idle()
          const argv = JSON.parse(fs.readFileSync(path.join(getSession(id)!.settingsDir, 'fake-args.json'), 'utf8'))
          expect(argv).toContain(`${family}-low`)
          await send(`answer ${family}`, family)
        }
        // После смены модели рендерер повторяет тот же редактор на тех же строках.
        fs.writeFileSync(path.join(getSession(id)!.settingsDir, 'fake-identical-prompt'), '')
        await send('anchor frame', 'anchor')
        await send('same frame', 'same')
        await send('after same frame', 'after', true)
        expect(await storedRequests(id)).toEqual([
          'answer gemini-4-carbon',
          'answer gemini-4-neon',
          'anchor frame',
          'same frame',
          'after same frame',
        ])
        expect(getSession(id)!.effort).toBe('low')
        // ConPTY нормализует VT; отдельно проверяем точные байты того же fake agy.
        await replayNativeFrame(fs.readFileSync(path.join(getSession(id)!.settingsDir, 'fake-prompt-frame'), 'utf8'))
      },
    )
  }, 120_000)
})
