import { describe, expect, it } from 'vitest'
import {
  MCP_CLIENT_OFFER,
  MCP_CLIENT_REVISIONS,
  MCP_CLIENT_STATELESS_OFFER,
  MCP_HANDSHAKE_REVISIONS,
  MCP_STATELESS_REVISIONS,
  pickMcpStatelessRevision,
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

  it('the client offers the newest stateless revision first and picks one a stateless server lists', () => {
    expect(MCP_CLIENT_STATELESS_OFFER).toBe(MCP_STATELESS_REVISIONS.at(-1))
    expect(pickMcpStatelessRevision('fixture', ['2099-01-01', MCP_CLIENT_STATELESS_OFFER])).toEqual({ ok: true, revision: MCP_CLIENT_STATELESS_OFFER })
  })

  it('a dual-era server with no stateless revision in common still allows initialize; a stateless-only one is refused', () => {
    const dual = pickMcpStatelessRevision('fixture', ['2025-11-25'])
    expect(dual).toMatchObject({ ok: false, handshake: true })
    const other = pickMcpStatelessRevision('fixture', ['2099-01-01'])
    expect(other).toMatchObject({ ok: false, handshake: false, refusal: { kind: 'mcp-revision-refused', answered: '2099-01-01' } })
    if (!other.ok) expect(other.refusal.message).toBe(
      `MCP server "fixture" supports protocol 2099-01-01; this client offered ${MCP_CLIENT_STATELESS_OFFER} and speaks ${[...MCP_CLIENT_REVISIONS, ...MCP_STATELESS_REVISIONS].join(', ')}.`,
    )
    expect(pickMcpStatelessRevision('fixture', 'nonsense')).toMatchObject({ ok: false, handshake: false, refusal: { answered: 'none' } })
  })
})
