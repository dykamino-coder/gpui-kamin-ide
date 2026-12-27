import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { stripBridgeContext, withoutBridgeContext } from './bridge-context'
import { appendJsonlEntries, jsonlEntriesByTab } from '../signals/jsonl'
import { receiveSubmission, submissions } from '../signals/submissions'

const block = '<bridge-context>\nBridge note…\n<conversation-history>\nUser: old\n</conversation-history>\n</bridge-context>'

describe('bridge context in the chat', () => {
  it.each(['claude', 'codex', 'antigravity'])('%s hides upload metadata from chat and the copy/save source', engine => {
    const inner = '<bridge-context>\nBridge uploads v1 {"owner":"chat","id":"id","attachments":[{"path":"secret.png"}]}\n</bridge-context>'
    const content = `hello\n\n<!-- bridge-context hmac=${'b'.repeat(64)} length=${inner.length} -->\n${inner}`
    const key = 'uploads-' + engine
    appendJsonlEntries(key, [{ type:'user', engine, uuid:key, parentUuid:null, message:{role:'user',content} } as unknown as JsonlEntryData])
    expect(jsonlEntriesByTab.value.get(key)?.[0]?.message?.content).toBe('hello')
  })

  it('shows only what the user wrote', () => {
    expect(withoutBridgeContext(`what was it?\n\n${block}`)).toBe('what was it?')
    expect(withoutBridgeContext('plain <b>text</b>')).toBe('plain <b>text</b>')
  })

  // The server signs every block with a marker line (server engine/handoff.ts);
  // an expanded user command carries its block before the typed text.
  it('shows only the typed text around signed blocks before and after it', () => {
    const sign = (inner: string) => `<!-- bridge-context hmac=${'a'.repeat(64)} length=${inner.length} -->\n${inner}`
    const typed = '/live1436 "two words" tail'
    const expansion = '<bridge-context>\nBridge note…\n<user-component name="live1436">\nBODY\n</user-component>\n</bridge-context>'
    expect(withoutBridgeContext(`${typed}\n\n${sign(block)}`)).toBe(typed)
    expect(withoutBridgeContext(`${sign(expansion)}\n\n${typed}`)).toBe(typed)
    expect(withoutBridgeContext(`${sign(`${expansion}\n\n${sign(block)}`)}\n\n${typed}`)).toBe(typed)
  })

  it('uses each signed span even beside literal opening and closing tags', () => {
    const mark = (inner: string) => `<!-- bridge-context hmac=${'a'.repeat(64)} length=${inner.length} -->\n${inner}`
    const typed = 'Explain <bridge-context> in my document, and </bridge-context> too'
    const signed = mark(block)
    expect(withoutBridgeContext(`${typed}\n\n${signed}`)).toBe(typed)
    expect(withoutBridgeContext(`${signed}\n\n${typed}`)).toBe(typed)
    expect(withoutBridgeContext(`${signed}\n\n${typed}\n\n${signed}`)).toBe(typed)
  })

  it('hides a block whose history quotes an earlier block', () => {
    const quoted = `<bridge-context>\nBridge note…\n<conversation-history>\nUser: hi\nAssistant: echo: hi ${block} [model=gpt]\n</conversation-history>\n</bridge-context>`
    expect(withoutBridgeContext(`next question\n\n${quoted}`)).toBe('next question')
  })

  it('cleans user rows and answers that quote the block, with string and block content', () => {
    const str = { type: 'user', uuid: 'u1', message: { role: 'user', content: `hi\n\n${block}` } } as JsonlEntryData
    const blocks = {
      type: 'user',
      uuid: 'u2',
      message: { role: 'user', content: [{ type: 'text', text: `hi\n\n${block}` }] },
    } as unknown as JsonlEntryData
    const reply = {
      type: 'assistant',
      uuid: 'a1',
      message: { role: 'assistant', content: [{ type: 'text', text: `Your message was:\n${block}\nDone.` }] },
    } as unknown as JsonlEntryData
    const plain = { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: block } } as JsonlEntryData
    const tool = {
      type: 'assistant',
      uuid: 'a3',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { note: block } }] },
    } as unknown as JsonlEntryData
    for (const e of [str, blocks, reply, plain, tool]) stripBridgeContext(e)
    expect(str.message!.content).toBe('hi')
    expect((blocks.message!.content as Array<{ text: string }>)[0]!.text).toBe('hi')
    expect((reply.message!.content as Array<{ text: string }>)[0]!.text).toBe('Your message was:\n\n\nDone.')
    expect(plain.message!.content).toBe('')
    // Tool input is data, not chat text: left as the model wrote it.
    expect((tool.message!.content as Array<{ input: { note: string } }>)[0]!.input.note).toBe(block)
  })

  it('shows the text the CLI stored as pasted content', () => {
    const content = '\n\n<pasted_content id="9459">\nLIVE-164 item1c: reply with one word: beta\n\n<!-- bridge-context hmac=' +
      'a'.repeat(64) +
      ' length=10 -->\n<bridge-context>\n[note]\n</bridge-context>\n</pasted_content id="9459">\n'
    const row = { type: 'user', message: { role: 'user', content } } as JsonlEntryData
    stripBridgeContext(row)
    expect(row.message?.content).toBe('LIVE-164 item1c: reply with one word: beta')
  })

  it('the store and the receipts never hold the hidden block', () => {
    appendJsonlEntries('t-bc', [
      { type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: `hi\n\n${block}` } } as unknown as JsonlEntryData,
    ])
    expect(jsonlEntriesByTab.value.get('t-bc')?.[0]?.message?.content).toBe('hi')
    receiveSubmission('t-bc', { id: 's1', state: 'read', text: `hi\n\n${block}` } as never)
    expect(submissions.value.get('t-bc')?.[0]?.text).toBe('hi')
  })
})
