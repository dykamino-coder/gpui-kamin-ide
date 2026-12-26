import { describe, expect, it } from 'vitest'
import { answerServerRequest } from './codex-server-requests'
import { JsonRpcError } from './jsonrpc'

describe('answerServerRequest', () => {
  it('rejects anything it does not know', () => {
    expect(() => answerServerRequest('currentTime/read')).toThrow(JsonRpcError)
  })
})
