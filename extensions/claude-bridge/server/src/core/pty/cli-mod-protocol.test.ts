// The module and the server read one protocol module (cli-mod/hooks/protocol.js).
import { describe, expect, it } from 'vitest'
import { CLI_MOD_PROTOCOL, moduleRequestBody, readModuleRequest } from '../../cli-mod/hooks/protocol.js'
import { CLI_MOD_VERSION } from '../../cli-mod/hooks/version.js'

const identity = { session: 'session-1', instance: '1-0.5', version: CLI_MOD_VERSION }

describe('CLI module protocol', () => {
  it('reads back what the module sends, with the route fields', () => {
    expect(readModuleRequest(moduleRequestBody(identity, { turnId: null, acks: [] }), 'session-1')).toEqual({
      protocol: CLI_MOD_PROTOCOL,
      ...identity,
      turnId: null,
      acks: [],
    })
  })

  it('refuses another session, protocol, version or an unbounded instance', () => {
    const body = (fields: Record<string, unknown>) =>
      JSON.stringify({ protocol: CLI_MOD_PROTOCOL, ...identity, ...fields })
    expect(readModuleRequest(moduleRequestBody(identity), 'session-2')).toBeNull()
    expect(readModuleRequest(body({ protocol: 2 }), 'session-1')).toBeNull()
    expect(readModuleRequest(body({ version: '0.0.1' }), 'session-1')).toBeNull()
    expect(readModuleRequest(body({ instance: '' }), 'session-1')).toBeNull()
    expect(readModuleRequest(body({ instance: 'x'.repeat(129) }), 'session-1')).toBeNull()
    expect(readModuleRequest('null', 'session-1')).toBeNull()
  })

  it('throws on a body that is not JSON (the server answers 400)', () => {
    expect(() => readModuleRequest('{', 'session-1')).toThrow()
  })
})
