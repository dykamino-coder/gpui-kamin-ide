import { chat } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

it('answers a message sent into a turn that is over before its Stop hook arrives', async () => {
  const own = await chat('/work/late-steer')
  const file = (name: string) => path.join(own.session.settingsDir, name)
  try {
    const turn = own.send('late Stop')
    await expect.poll(() => fs.existsSync(file('fake-late-stop.pending')), { timeout: 20_000 }).toBe(true)
    own.client.send({ type: 'session:submitText', data: 'also check the tests', submissionId: 'late' })
    // Bridge still sees the turn and steers; the key finds none.
    await own.client.next((f) => f.type === 'session:submission' && f.id === 'late' && f.cutIn, 20_000)
    await own.client.output('also check the tests')
    fs.writeFileSync(file('fake-late-stop.release'), '')
    await turn
    await own.client.next((f) => f.type === 'session:submission' && f.id === 'late' && f.state === 'read', 20_000)
    await own.client.output('turn-end also check the tests')
    expect(fs.existsSync(file('fake-steered.txt'))).toBe(false)
  } finally {
    own.close()
  }
}, 90_000)
