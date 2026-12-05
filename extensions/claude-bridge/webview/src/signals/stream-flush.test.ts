import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('stream publication without animation frames', () => {
  it.each([false, true])('both clients publish growing text when background frames run=%s', async (backgroundFramesRun) => {
    vi.useFakeTimers()
    const clients = []
    for (const framesRun of [true, backgroundFramesRun]) {
      vi.resetModules()
      let frame = 0
      const frames = new Map<number, FrameRequestCallback>()
      const requestFrame = (callback: FrameRequestCallback) => {
        frames.set(++frame, callback)
        return frame
      }
      vi.stubGlobal('requestAnimationFrame', requestFrame)
      vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
      const store = await import('./jsonl')
      const tab: string = `client-${clients.length}`
      store.applyStreamingEntry(tab, {
        type: 'assistant', uuid: 'stream-msg', __streaming: true,
        message: { id: 'msg', role: 'assistant', content: [{ type: 'text', text: '' }] },
      } as JsonlEntryData)
      let rendered = ''
      const dispose = store.jsonlEntriesByTab.subscribe(value => {
        const content = value.get(tab)?.[0]?.message?.content
        rendered = Array.isArray(content) ? content.map(b => 'text' in b ? b.text : '').join('') : ''
      })
      clients.push({ store, tab, frames, framesRun, requestFrame, dispose, rendered: () => rendered })
    }
    try {
      let expected = ''
      for (const part of ['first ', 'growing ', 'answer ', 'before switch']) {
        expected += part
        for (const client of clients) {
          vi.stubGlobal('requestAnimationFrame', client.requestFrame)
          vi.stubGlobal('cancelAnimationFrame', (id: number) => client.frames.delete(id))
          client.store.applyStreamingDelta(client.tab, { msgId: 'msg', blockIdx: 0, appendText: part, kind: 'text' })
          if (client.framesRun) {
            for (const callback of client.frames.values()) callback(0)
            client.frames.clear()
          }
        }
        vi.advanceTimersByTime(100)
        expect(clients.map(c => c.rendered())).toEqual([expected, expected])
      }
    } finally { for (const client of clients) client.dispose() }
  })
})
