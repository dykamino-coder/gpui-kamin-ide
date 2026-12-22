import { describe, expect, it } from 'vitest'
import { invokeFailure, invokeReply, invokeResult } from '../workspace-protocol'

describe('invoke replies', () => {
  const invoke = { kind: 'invoke' as const, id: 7, generation: 'doc-1', channel: 'files:read', args: [] }

  it('names the invoke they answer and carry its result', () => {
    expect(invokeResult(invoke, { text: 'a' })).toEqual({ kind: 'invoke-reply', id: 7, generation: 'doc-1', ok: true, result: { text: 'a' } })
  })

  it('carry the error text, the fallback for a non-error and a code only when there is one', () => {
    expect(invokeFailure(invoke, new Error('denied'), 'Failed')).toEqual({ kind: 'invoke-reply', id: 7, generation: 'doc-1', ok: false, error: 'denied' })
    expect(invokeFailure(invoke, { code: 'X' }, 'Failed', 'X')).toEqual({ kind: 'invoke-reply', id: 7, generation: 'doc-1', ok: false, error: 'Failed', errorCode: 'X' })
    expect(invokeFailure(invoke, 'plain text', 'Failed')).toMatchObject({ error: 'plain text' })
  })

  it('answer a malformed invoke with what it named, so JSON leaves out the rest', () => {
    expect(JSON.parse(JSON.stringify(invokeReply({}, { ok: false, error: 'refused', errorCode: 'INVOKE_CAPACITY' }))))
      .toEqual({ kind: 'invoke-reply', ok: false, error: 'refused', errorCode: 'INVOKE_CAPACITY' })
  })
})
