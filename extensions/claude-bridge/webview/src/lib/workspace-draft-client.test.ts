// Гонки страниц и потеря ответа не должны затирать текст или повторять записи.
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { WorkspaceDraftReply, WorkspaceDraftState, WorkspaceDraftUpdate } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string) => ({ text, attachments: [] })
const state = (revision: number, text: string) => ({ revision, value: value(text) })
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
function fixture() {
  let saved: WorkspaceDraftState = state(0, '')
  const calls: { base: number; text: string; resolve: (reply: WorkspaceDraftReply) => void; reject: (error: Error) => void }[] = []
  const rendered: string[] = []
  const client = new WorkspaceDraftClient({ get: async () => saved,
    update: (_id, base, draft) => new Promise((resolve, reject) => calls.push({ base, text: draft.text, resolve, reject })) })
  client.watch('tab', draft => rendered.push(draft.text))
  return { client, calls, rendered, saved: (next: WorkspaceDraftState) => { saved = next } }
}
describe('host-owned composer drafts', () => {
  it('has the draft of an open chat at once when the host told of it before the input asked', () => {
    const get = vi.fn(async () => state(3, 'told'))
    const client = new WorkspaceDraftClient({ get, update: vi.fn() })
    const rendered: string[] = []
    client.observe('closed', state(3, 'of a closed chat'))
    client.retain(['tab'])
    client.observe('tab', state(3, 'told'))
    client.watch('tab', draft => rendered.push(draft.text))
    expect(rendered).toEqual(['told'])
    expect(get).not.toHaveBeenCalled()
    expect(client.ready('closed')).toBe(false)
  })
  it('saves early typing once on a pristine host and asks before replacing any previous revision', async () => {
    const first = fixture()
    first.client.save('tab', value('during initial read'))
    await tick()
    expect(first.calls.map(write => write.text)).toEqual(['during initial read'])
    first.calls[0].resolve({ accepted: true, state: state(1, 'during initial read') })
    await tick()
    expect(first.client.status('tab')).toBe('saved')

    const update = vi.fn()
    const client = new WorkspaceDraftClient({ get: async () => state(2, ''), update })
    client.save('a', value('local'))
    await tick()
    expect(update).not.toHaveBeenCalled()
    expect(client.status('a')).toBe('conflict')
  })
  it('keeps local typing when an incomplete acknowledgement triggers a stale read', async () => {
    let saved = state(0, '')
    let writes = 0
    const client = new WorkspaceDraftClient({ get: async () => saved,
      update: async () => {
        writes++
        return { accepted: true, state: { revision: 1, value: { text: 'local' }, manifest: 'unknown' } }
      } })
    const rendered: string[] = []
    client.watch('tab', draft => rendered.push(draft.text))
    await tick()
    client.save('tab', value('local'))
    await tick()
    expect(rendered).toEqual([''])
    expect(client.status('tab')).not.toBe('saved')
    client.watch('tab', draft => rendered.push(draft.text))
    expect(rendered.at(-1)).toBe('local')
    saved = state(1, 'local')
    client.refresh('tab')
    await tick()
    expect(client.status('tab')).toBe('saved')
    expect(writes).toBe(1)
  })
  it('does not send a second copy of uploaded image bytes over the draft limit', async () => {
    const updates: WorkspaceDraftUpdate[] = []
    const client = new WorkspaceDraftClient({ get: async () => state(0, ''),
      update: async (_id, base, draft) => {
        updates.push(draft)
        return { accepted: true, state: { revision: base + 1, value: { ...draft, attachments: draft.attachments! } } }
      } })
    client.watch('tab', () => {})
    await tick()
    const ref = { name: 'shot.png', ext: 'png', path: '/tmp/bridge-upload-' + 'a'.repeat(64) + '/payload/shot.png' }
    const dataUri = 'data:image/png;base64,' + 'A'.repeat(9 * 1024 * 1024)
    client.save('tab', { text: 'keep this text', attachments: [{ ...ref, dataUri }] })
    await tick()
    expect(updates).toEqual([{ text: 'keep this text', attachments: [ref] }])
    expect(client.status('tab')).toBe('saved')
  })
  it('restores a navigation original only through a fresh durable CAS and recovers a lost reply', async () => {
    const f = fixture()
    await tick()
    const original = { text: 'exact\n────\n(current)', attachments: [] }
    const restoring = f.client.restore('tab', original)
    await tick()
    expect(f.rendered.at(-1)).toBe('')
    expect(f.calls[0].base).toBe(0)
    f.saved({ revision: 1, value: original })
    f.calls[0].reject(new Error('reply lost'))
    expect(await restoring).toBe(false)
    expect(await f.client.restore('tab', original)).toBe(true)
    expect(f.rendered.at(-1)).toBe(original.text)
    expect(f.calls).toHaveLength(1)
  })
  it('keeps the navigation offer until its entire attachment manifest is confirmed', async () => {
    const initial = state(0, '')
    const client = new WorkspaceDraftClient({
      get: async () => initial,
      update: async () => ({
        accepted: true, state: { revision: 1, manifest: 'unknown', value: { text: 'local' } },
      }),
    })
    const offer = { text: 'local', attachments: [{ name: 'notes.txt', path: '/notes.txt', ext: 'txt' }] }
    expect(await client.restore('a', offer)).toBe(false)
  })
  it('does not overwrite another window or local input while restoring a navigation offer', async () => {
    const f = fixture()
    await tick()
    f.saved(state(1, 'other window'))
    expect(await f.client.restore('tab', value('original'))).toBe(false)
    expect(f.calls).toHaveLength(0)
    f.client.save('tab', value('new typing'))
    expect(await f.client.restore('tab', value('original'))).toBe(false)
    expect(f.calls.map(call => call.text)).toEqual(['new typing'])
  })
  it('applies a received refusal to newer local typing and preserves attachments', async () => {
    const { client, calls, rendered } = fixture()
    await tick()
    client.save('tab', value('first'))
    client.save('tab', { text: 'new typing', attachments: [{ id: 'image', name: 'image.png', path: '/image.png' }] } as any)
    let edited: unknown
    await client.edit('tab', draft => {
      edited = draft.attachments
      return { ...draft, text: draft.text + '\n/compact' }
    })
    expect(edited).toEqual([{ id: 'image', name: 'image.png', path: '/image.png' }])
    expect(rendered.at(-1)).toBe('new typing\n/compact')
    calls[0].resolve({ accepted: true, state: state(1, 'first') })
    await tick()
    expect(calls[1].text).toBe('new typing\n/compact')
  })
  it('a refused clear is no conflict when the host already cleared the draft with the sent message', async () => {
    const f = fixture()
    await tick()
    f.client.save('tab', value('sent text'))
    f.calls[0].resolve({ accepted: true, state: state(1, 'sent text') })
    await tick()
    // The page clears its input after Send; the host cleared it first (revision 2).
    f.client.save('tab', value(''))
    f.client.observe('tab', { revision: 2, value: value('') } as any)
    f.calls[1].resolve({ accepted: false, state: state(2, '') } as any)
    await tick()
    expect(f.client.status('tab')).toBe('saved')
    f.client.save('tab', value('next'))
    expect(f.calls[2]?.base).toBe(2)
  })
  it('A4: releases the last closed subscription and does not refresh it after reconnect', async () => {
    const reads: string[] = []
    const client = new WorkspaceDraftClient({ get: async id => { reads.push(id); return state(0, '') }, update: async () => { throw new Error('unexpected write') } })
    const stop = client.watch('closed', () => {})
    await tick()
    client.retain([]); stop(); client.refresh(); await tick()
    expect(reads).toEqual(['closed'])
  })
  it('does not read attachment payloads again while typing into the same draft', async () => {
    let reads = 0
    const attachments = [{ path: '/image.png', name: 'image.png', ext: 'png',
      get dataUri() { reads++; return 'data:image/png;base64,cGljdHVyZQ==' } }]
    const patches: { text: string; attachments?: unknown[] }[] = []
    const client = new WorkspaceDraftClient({ get: async () => ({ ...state(0, ''), manifest: 'empty' }),
      update: async (_id, revision, draft) => {
        patches.push(draft)
        return { accepted: true, state: { revision: revision + 1, manifest: 'image',
          value: draft.attachments ? { text: draft.text, attachments } : { text: draft.text } } }
      } })
    client.watch('typing', () => {})
    await tick()
    client.save('typing', { text: 'first', attachments })
    await tick()
    reads = 0
    for (let i = 0; i < 20; i++) client.save('typing', { text: `edit ${i}`, attachments })
    await tick()
    expect(reads).toBe(0)
    expect(patches.length).toBeGreaterThan(1)
    expect(patches.slice(1).every(patch => !('attachments' in patch))).toBe(true)
    expect(client.status('typing')).toBe('saved')
  })
  it('coalesces local edits with CAS while accepted events never overwrite newer typing', async () => {
    const { client, calls, rendered } = fixture()
    await tick()
    client.save('tab', value('first'))
    client.save('tab', value('newer'))
    client.observe('tab', state(1, 'first'))
    expect(rendered).toEqual([''])
    calls[0].resolve({ accepted: true, state: state(1, 'first') })
    await tick()
    expect(calls.map(call => [call.base, call.text])).toEqual([[0, 'first'], [1, 'newer']])
    calls[1].resolve({ accepted: true, state: state(2, 'newer') })
    await tick()
    expect(client.status('tab')).toBe('saved')
    client.observe('tab', state(3, 'another page'))
    expect(rendered.at(-1)).toBe('another page')
  })
  it('retains conflicting local text and requires an explicit choice before overwriting another page', async () => {
    const { client, calls, rendered } = fixture()
    await tick()
    client.save('tab', value('local'))
    client.observe('tab', state(1, 'remote'))
    calls[0].resolve({ accepted: false, state: state(1, 'remote') })
    await tick()
    expect(client.status('tab')).toBe('conflict')
    expect(rendered).toEqual([''])
    client.save('tab', value('local edited'))
    expect(calls).toHaveLength(1)
    client.resolve('tab', true)
    expect(calls[1].base).toBe(1)
    calls[1].resolve({ accepted: true, state: state(2, 'local edited') })
    await tick()
    expect(client.status('tab')).toBe('saved')
    client.save('tab', value('conflicting again'))
    calls[2].resolve({ accepted: false, state: state(3, 'remote latest') })
    await tick()
    client.resolve('tab', false)
    expect(rendered.at(-1)).toBe('remote latest')
    expect(calls).toHaveLength(3)
  })
  it('reads after disconnect without replaying uncertain writes, including an already committed clear', async () => {
    const { client, calls, saved, rendered } = fixture()
    await tick()
    client.save('tab', value('uncertain'))
    client.disconnected()
    calls[0].reject(new Error('lost reply'))
    await tick()
    expect(client.status('tab')).toBe('unsaved')
    saved(state(1, 'other page'))
    client.refresh(); await tick()
    expect(client.status('tab')).toBe('conflict')
    expect(calls).toHaveLength(1)
    client.resolve('tab', false)
    client.save('tab', value(''))
    calls[1].reject(new Error('lost reply after commit'))
    await tick()
    saved(state(2, ''))
    client.refresh(); await tick()
    expect(client.status('tab')).toBe('saved')
    expect(rendered.at(-1)).toBe('')
    expect(calls).toHaveLength(2)
  })
})
