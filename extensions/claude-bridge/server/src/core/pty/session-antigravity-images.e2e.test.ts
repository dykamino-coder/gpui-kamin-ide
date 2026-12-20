import { chat } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

it('shows native image progress before the final Antigravity picture arrives', async () => {
  const { client, session, close } = await chat('/work/native-picture')
  try {
    client.send({ type: 'session:submitText', data: 'fake picture', submissionId: 'picture' })
    const progress = (active: boolean) =>
      client.next((f) => f.type === 'streaming:entry' && f.entry.__imageGeneration && f.entry.__streaming === active)
    const start = await progress(true)
    expect(start.entry.message.content).toEqual([])
    fs.writeFileSync(path.join(session.settingsDir, 'image-started'), '')
    expect((await progress(false)).entry.uuid).toBe(start.entry.uuid)
    const picture = (e: Record<string, any>) => e.type === 'assistant' && e.message?.content?.[0]?.type === 'image'
    const live = await client.entry(picture)
    expect(live.message.content[0].source).toMatchObject({
      media_type: 'image/png',
      data: expect.stringMatching(/^iVBOR/),
    })
    expect(client.entries().filter(picture)).toHaveLength(1)
    expect(client.mcpCalls).toHaveLength(0)
  } finally {
    close()
  }
}, 30_000)
