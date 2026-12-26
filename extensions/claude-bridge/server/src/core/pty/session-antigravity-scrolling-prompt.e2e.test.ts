import { withChat, storedRequests, receipt } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

it('delivers four messages after the live model round trip and scrolling repaint, including Stop and Send now', async () => {
  const { getSession } = await import('./session-core')
  const { engineModeChangeBlocker } = await import('./permission-modes')
  await withChat(
    { cwd: '/work/scrolling-roundtrip', model: 'gemini-4-neon-low', effort: 'low' },
    async ({ client, sessionId }) => {
      let id = sessionId
      const idle = async () => {
        await expect
          .poll(() => engineModeChangeBlocker(getSession(id)!, 'plan'), { timeout: 30_000 })
          .toBeUndefined()
          .catch(async (error) => {
            const { getSessionInputSnapshot } = await import('./session-input-coordinator')
            throw new Error(
              JSON.stringify({ input: getSessionInputSnapshot(getSession(id)!), tail: client.frames.slice(-15) }),
              { cause: error },
            )
          })
      }
      const resize = () => client.send({ type: 'session:resize', cols: 83, rows: 20 })
      const answered = async (text: string, at: number) => {
        await client
          .next(
            receipt(text, (f) => f.state === 'read'),
            30_000,
            at,
          )
          .catch(async (error) => {
            const { getSessionInputSnapshot } = await import('./session-input-coordinator')
            throw new Error(
              `${text}: ${JSON.stringify({
                input: getSessionInputSnapshot(getSession(id)!),
                receipts: client.frames.slice(at).filter((f) => f.type === 'session:submission'),
                output: client.frames
                  .slice(at)
                  .filter((f) => f.type === 'session:output')
                  .map((f) => f.data)
                  .join('')
                  .slice(-3000),
              })}`,
              { cause: error },
            )
          })
        await client.output(`turn-end ${text}`, at)
        await idle()
      }
      const send = async (text: string) => {
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: text, submissionId: text })
        await answered(text, at)
      }
      // First message goes immediately, without waiting for the first prompt.
      await send('initial')
      for (const family of ['gemini-4-carbon', 'gemini-4-neon']) {
        const at = client.frames.length
        client.send({ type: 'session:change-model', model: `${family}-high` })
        const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, at)
        id = restarted.sessionId
        expect(restarted).toMatchObject({ model: `${family}-low`, effort: 'low' })
        await idle()
        await send(family)
      }
      resize()
      await idle()
      fs.writeFileSync(path.join(getSession(id)!.settingsDir, 'fake-scrolling-prompt'), '')
      for (let n = 1; n <= 4; n++) await send(`follow-up ${n}`)

      for (const action of ['stop', 'push']) {
        const dir = getSession(id)!.settingsDir
        const current = action === 'stop' ? 'slow' : 'wait for Stop'
        const pending = action === 'stop' ? 'fake-slow.running' : 'fake-stop.pending'
        fs.rmSync(path.join(dir, pending), { force: true })
        client.send({ type: 'session:submitText', data: current, submissionId: `current-${action}` })
        await expect.poll(() => fs.existsSync(path.join(dir, pending)), { timeout: 60_000 }).toBe(true)
        const at = client.frames.length
        const text = `after ${action}`
        client.send({ type: 'session:submitText', data: text, submissionId: text })
        expect(await client.next(receipt(text), 20_000, at)).toMatchObject({ state: 'queued' })
        if (action === 'stop') client.send({ type: 'session:interrupt' })
        else {
          client.send({ type: 'session:submission-action', id: text, action: 'push' })
          // Send now still waits for the active turn, then crosses the repainted prompt.
          fs.writeFileSync(path.join(dir, 'fake-stop.release'), '')
        }
        await answered(text, at)
      }
      expect(await storedRequests(id)).toEqual([
        'initial',
        'gemini-4-carbon',
        'gemini-4-neon',
        'follow-up 1',
        'follow-up 2',
        'follow-up 3',
        'follow-up 4',
        'slow',
        'after stop',
        'wait for Stop',
        'after push',
      ])
    },
    { FAKE_AGY_CANCEL: 'screen' },
  )
}, 150_000)
