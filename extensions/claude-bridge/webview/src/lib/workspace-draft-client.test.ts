// Гонки страниц и потеря ответа не должны затирать текст или повторять записи.
import { describe, expect, it } from 'vitest'
import { WorkspaceDraftClient } from './workspace-draft-client'
import type { WorkspaceDraft, WorkspaceDraftReply, WorkspaceDraftState, WorkspaceDraftUpdate } from '../../shared/workspace-draft'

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
  it('a rejected stale write replaces its outgoing queue with the authoritative empty queue', async () => {
    const outgoing = [{ id: 'stale', ...value('already sent elsewhere') }]
    let rendered: WorkspaceDraft | undefined
    const client = new WorkspaceDraftClient({
      get: async () => ({ revision: 1, value: { ...value('next'), outgoing } }),
      update: async () => ({ accepted: false, state: { revision: 2, value: { ...value('remote'), outgoing: [] } } }),
    })
    client.watch('tab', draft => { rendered = draft }); await tick()
    client.save('tab', { ...value('local'), outgoing }); await tick()
    expect(client.status('tab')).toBe('conflict')
    client.resolve('tab', false)
    expect(rendered).toEqual(value('remote'))
  })
  it('round3 B1 persists outgoing separately and omits unchanged outgoing payloads during subsequent typing', async () => {
    let saved: WorkspaceDraftState = state(0, '')
    const patches: WorkspaceDraftUpdate[] = []
    const client = new WorkspaceDraftClient({ get: async () => saved, update: async (_id, revision, patch) => {
      patches.push(patch)
      saved = { revision: revision + 1, manifest: 'empty', value: { ...saved.value, ...patch } }
      return { accepted: true, state: saved }
    } })
    client.watch('tab', () => {}); await tick()
    const outgoing = [{ id: 'first', text: 'first', attachments: [{ path: '/ready.txt', name: 'ready.txt', ext: 'txt' }] }]
    client.save('tab', { ...value(''), outgoing }); await tick()
    client.save('tab', { ...value('second'), outgoing }); await tick()
    expect(patches[0].outgoing).toEqual(outgoing)
    expect(patches[1]).toEqual({ text: 'second' })
    let restored: WorkspaceDraft | undefined
    const reloaded = new WorkspaceDraftClient({ get: async () => saved, update: async () => { throw new Error('no automatic send') } })
    reloaded.watch('tab', draft => { restored = draft }); await tick()
    expect(restored).toEqual({ ...value('second'), outgoing })
    client.save('tab', value('second')); await tick()
    expect(patches[2].outgoing).toEqual([])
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
