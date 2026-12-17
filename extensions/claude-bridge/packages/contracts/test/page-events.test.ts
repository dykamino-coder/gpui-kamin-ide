import { describe, expect, it } from 'vitest'
import { emitPageEvent, pageEventSender, tabEventPublisher } from '../page-events'

describe('host -> page events', () => {
  it('sends a declared event with the arguments its listener takes', () => {
    const sent: unknown[][] = []
    const target = { send: (...args: unknown[]) => { sent.push(args) } }
    emitPageEvent(target, 'session:title', 'tab-1', 'Fix auth')
    emitPageEvent(target, 'bridge:reconnected')
    tabEventPublisher(target, 'tab-1')('commands:output', { id: 'c1', output: 'done' })
    pageEventSender(target)('tab:closed', 'tab-2')
    expect(sent).toEqual([
      ['session:title', 'tab-1', 'Fix auth'],
      ['bridge:reconnected'],
      ['commands:output', 'tab-1', { id: 'c1', output: 'done' }],
      ['tab:closed', 'tab-2'],
    ])
  })

  it('does not compile a channel no page listens on or arguments its listener does not take', () => {
    const target = { send: () => {} }
    // @ts-expect-error no page listens on this channel
    emitPageEvent(target, 'session:unknown', 'tab-1')
    // @ts-expect-error the title listener takes a tab id and a string
    emitPageEvent(target, 'session:title', 'tab-1', 42)
    // @ts-expect-error the tab id comes first
    emitPageEvent(target, 'tab:closed')
    // @ts-expect-error a tab publisher adds the tab id itself
    tabEventPublisher(target, 'tab-1')('commands:output', 'tab-1', { id: 'c1', output: 'done' })
    expect(true).toBe(true)
  })
})
