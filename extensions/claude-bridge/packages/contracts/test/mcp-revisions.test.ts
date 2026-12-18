import { describe, expect, it } from 'vitest'
import {
  MCP_CLIENT_OFFER,
  MCP_CLIENT_REVISIONS,
  MCP_HANDSHAKE_REVISIONS,
  acceptMcpInitialize,
  answerMcpInitialize,
  mcpRevisionAtLeast,
} from '../mcp-revisions.js'

describe('MCP revisions', () => {
  it('lists the handshake revisions oldest first and the client offers its newest', () => {
    expect([...MCP_HANDSHAKE_REVISIONS]).toEqual([...MCP_HANDSHAKE_REVISIONS].sort())
    expect(MCP_CLIENT_OFFER).toBe(MCP_CLIENT_REVISIONS.at(-1))
    expect(mcpRevisionAtLeast('2025-06-18', '2025-03-26')).toBe(true)
    expect(mcpRevisionAtLeast('2024-11-05', '2025-03-26')).toBe(false)
  })

  it('the server answers a supported revision unchanged and anything else with its newest', () => {
    for (const revision of MCP_HANDSHAKE_REVISIONS) expect(answerMcpInitialize(revision)).toBe(revision)
    expect(answerMcpInitialize('2099-01-01')).toBe('2025-11-25')
    expect(answerMcpInitialize(undefined)).toBe('2024-11-05')
  })

  it('the client accepts every revision it speaks and refuses others naming both versions', () => {
    for (const revision of MCP_HANDSHAKE_REVISIONS) expect(acceptMcpInitialize('fixture', revision)).toEqual({ ok: true, revision })
    const refused = acceptMcpInitialize('fixture', '2026-07-28')
    expect(refused).toMatchObject({ ok: false, refusal: { kind: 'mcp-revision-refused', server: 'fixture', offered: MCP_CLIENT_OFFER, answered: '2026-07-28' } })
    if (refused.ok) throw new Error('accepted')
    expect(refused.refusal.message).toContain('2026-07-28')
    expect(refused.refusal.message).toContain(MCP_CLIENT_OFFER)
    expect(acceptMcpInitialize('fixture', undefined)).toEqual({ ok: true, revision: '2024-11-05' })
    expect(acceptMcpInitialize('fixture', 20251125)).toMatchObject({ ok: false, refusal: { answered: '20251125' } })
  })
})