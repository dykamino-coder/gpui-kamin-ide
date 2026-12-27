import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileFixture } from './file-fixture.js'

type Client = ReturnType<Awaited<ReturnType<typeof fileFixture>>['client']>

async function sync(client: Client, fileViewId?: string) {
  await client.send('workspace:sync', { fileViewId })
  const frame = client.frames.filter(frame => frame.kind === 'event' && frame.channel === 'workspace:files-state').at(-1)
  assert.ok(Array.isArray(frame?.args))
  return frame.args[0] as { id: string; panel: unknown }
}

test('duplicating and closing one page cannot exhaust file views', async t => {
  const f = await fileFixture(t)
  const original = f.client()
  const panel = { version: 1, tabs: {}, previewModes: [], attachActiveFile: true }
  await original.send('workspace:file-panel', panel)
  const { id } = await sync(original)
  let last = ''
  for (let i = 0; i < 40; i++) {
    const copy = f.client()
    const state = await sync(copy, id)
    assert.notEqual(state.id, id)
    assert.deepEqual(state.panel, panel)
    await copy.send('workspace:file-panel', { ...panel, attachActiveFile: false })
    last = state.id
    copy.attachment.dispose()
  }
  assert.deepEqual((await sync(original)).panel, panel)
  const restored = await sync(f.client(), last)
  assert.equal(restored.id, last)
  assert.deepEqual(restored.panel, { ...panel, attachActiveFile: false })
})

test('all live views keep their slots and a disconnect frees capacity', async t => {
  const f = await fileFixture(t)
  const { id } = await sync(f.client())
  const copies = Array.from({ length: 31 }, () => f.client())
  for (const page of copies) await sync(page, id)
  await assert.rejects(sync(f.client(), id), /file-view limit/)
  copies[0]!.attachment.dispose()
  assert.notEqual((await sync(f.client(), id)).id, id)
})
