import { describe, expect, it } from 'vitest'
import {
  CLIENT_ELICITATION_ANSWER,
  CLIENT_ELICITATION_FEATURE,
  CLIENT_ELICITATION_RECONNECT,
  CLIENT_ELICITATION_VERSION,
  LIMITS,
  advertisesClientElicitation,
  clientElicitationAnswer,
  keepsClientElicitations,
  parseClientElicitationAnswer,
  parseClientElicitationCancel,
  parseClientElicitationRequest,
} from '../index'
import { ACCEPT, CANCEL, FORM_REQUEST, MALFORMED_REQUESTS, URL_REQUEST } from '../fixtures'

describe('client elicitation contract', () => {
  it('reads its own fixtures back unchanged', () => {
    expect(parseClientElicitationRequest(FORM_REQUEST)).toEqual(FORM_REQUEST)
    expect(parseClientElicitationRequest(URL_REQUEST)).toEqual(URL_REQUEST)
    expect(parseClientElicitationCancel(CANCEL)).toEqual(CANCEL)
    expect(parseClientElicitationAnswer(ACCEPT)).toEqual(ACCEPT)
  })

  it('refuses each malformed request, keeping the id only when it can still be answered', () => {
    for (const { value, id } of MALFORMED_REQUESTS) {
      const refused = parseClientElicitationRequest(value)
      expect(refused).toHaveProperty('error')
      expect((refused as { id?: string }).id).toBe(id)
    }
  })

  it('holds every text to its bound', () => {
    const at = (field: string, length: number) =>
      parseClientElicitationRequest({ ...FORM_REQUEST, [field]: 'x'.repeat(length) })
    expect(at('serverName', LIMITS.serverName)).not.toHaveProperty('error')
    expect(at('serverName', LIMITS.serverName + 1)).toHaveProperty('error')
    expect(at('message', LIMITS.message + 1)).toHaveProperty('error')
    expect(parseClientElicitationRequest({ ...FORM_REQUEST, id: 'x'.repeat(LIMITS.id + 1) })).toEqual({
      error: 'missing or invalid id',
    })
    const big = { type: 'object', properties: { a: { description: 'x'.repeat(LIMITS.schemaBytes) } } }
    expect(parseClientElicitationRequest({ ...FORM_REQUEST, requestedSchema: big })).toHaveProperty('error')
    const url = (value: string) => parseClientElicitationRequest({ ...URL_REQUEST, url: value })
    expect(url('https://example.test/' + 'a'.repeat(LIMITS.url))).toHaveProperty('error')
    expect(url('javascript:alert(1)')).toHaveProperty('error')
    expect(url('ftp://example.test/')).toHaveProperty('error')
  })

  it('names an unsupported version and keeps the id', () => {
    expect(parseClientElicitationCancel({ ...CANCEL, v: CLIENT_ELICITATION_VERSION + 1 })).toEqual({
      error: `unsupported version ${CLIENT_ELICITATION_VERSION + 1}`,
      id: CANCEL.id,
    })
    expect(parseClientElicitationCancel({ ...CANCEL, type: CLIENT_ELICITATION_ANSWER })).toHaveProperty('error')
  })

  it('keeps content only on accept, and refuses an unknown action or non-object content', () => {
    const answer = { type: CLIENT_ELICITATION_ANSWER, v: CLIENT_ELICITATION_VERSION, id: 'a' }
    expect(parseClientElicitationAnswer({ ...answer, action: 'decline', content: { x: 1 } })).toEqual({
      ...answer,
      action: 'decline',
    })
    expect(parseClientElicitationAnswer({ ...answer, action: 'maybe' })).toEqual({ error: 'unknown action', id: 'a' })
    expect(parseClientElicitationAnswer({ ...answer, action: 'accept', content: [1] })).toEqual({
      error: 'invalid content',
      id: 'a',
    })
    expect(clientElicitationAnswer('a', 'accept', { x: 1 })).toEqual({ ...answer, action: 'accept', content: { x: 1 } })
    expect(clientElicitationAnswer('a', 'cancel', { x: 1 })).toEqual({ ...answer, action: 'cancel' })
  })

  it('reads the reconnect promise only from a frame that advertises this version', () => {
    const created = { type: 'session:created', [CLIENT_ELICITATION_FEATURE]: CLIENT_ELICITATION_VERSION }
    expect(advertisesClientElicitation(created)).toBe(true)
    expect(keepsClientElicitations(created)).toBe(false)
    expect(keepsClientElicitations({ ...created, [CLIENT_ELICITATION_RECONNECT]: true })).toBe(true)
    const older = { type: 'session:created', [CLIENT_ELICITATION_RECONNECT]: true }
    expect(keepsClientElicitations(older)).toBe(false)
    expect(advertisesClientElicitation(null)).toBe(false)
  })
})
