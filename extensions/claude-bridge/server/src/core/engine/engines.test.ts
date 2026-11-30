import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_ENGINES,
  engineDescriptor,
  engineEnabled,
  engineDisplayName,
  engineOrLegacy,
  isAgentEngineId,
  parseEngineId,
  requestedEngine,
  UnknownEngineError,
} from './engines'
import { storedDefaultEngine } from './agent-preferences'
import { parseEngineFilter } from '../stats/engine-filter'

describe('engine registry', () => {
  it('requires the owner to explicitly enable Antigravity', () => {
    try {
      vi.stubEnv('BRIDGE_ANTIGRAVITY_ENABLED', undefined)
      expect(engineEnabled('antigravity')).toBe(false)
      vi.stubEnv('BRIDGE_ANTIGRAVITY_ENABLED', 'true')
      expect(engineEnabled('antigravity')).toBe(false)
      vi.stubEnv('BRIDGE_ANTIGRAVITY_ENABLED', '1')
      expect(engineEnabled('antigravity')).toBe(true)
      expect(engineEnabled('claude')).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('lists the registered engines with their names and tool prefixes', () => {
    expect(AGENT_ENGINES).toEqual(['claude', 'codex', 'antigravity'])
    expect(engineEnabled('antigravity')).toBe(process.env.BRIDGE_ANTIGRAVITY_ENABLED === '1')
    expect(engineDisplayName('claude')).toBe('Claude')
    expect(engineDisplayName('codex')).toBe('ChatGPT')
    expect(engineDescriptor('claude').mcpToolPrefix).toBe('mcp__user-tools__')
    expect(engineDescriptor('codex').mcpToolPrefix).toBe('mcp__bridge__')
  })

  it('keeps Antigravity accounting separate from Claude', () => {
    expect(parseEngineFilter('antigravity')).toBe('antigravity')
  })

  it('accepts only registered ids, not inherited object keys', () => {
    expect(isAgentEngineId('codex')).toBe(true)
    expect(isAgentEngineId('gpt')).toBe(false)
    expect(isAgentEngineId('toString')).toBe(false)
    expect(isAgentEngineId(undefined)).toBe(false)
  })

  it('tells absent, known and unknown engine ids apart', () => {
    expect(parseEngineId(undefined)).toEqual({ kind: 'absent' })
    expect(parseEngineId(null)).toEqual({ kind: 'absent' })
    expect(parseEngineId('codex')).toEqual({ kind: 'known', engine: 'codex' })
    expect(parseEngineId('future-engine')).toEqual({ kind: 'unknown', value: 'future-engine' })
    expect(parseEngineId(7)).toEqual({ kind: 'unknown', value: '7' })
    expect(parseEngineId('a\nb'.repeat(40))).toEqual({ kind: 'unknown', value: 'a?b'.repeat(40).slice(0, 64) })
  })

  it('reads absent stored engines as legacy Claude and refuses unknown ones', () => {
    expect(engineOrLegacy(undefined)).toBe('claude')
    expect(engineOrLegacy('codex')).toBe('codex')
    expect(() => engineOrLegacy('future-engine')).toThrow(UnknownEngineError)
    expect(() => engineOrLegacy('future-engine')).toThrow('Unknown agent engine "future-engine"')
  })

  it('takes a client engine request as none, a registered engine, or a refusal', () => {
    expect(requestedEngine(undefined)).toBeUndefined()
    expect(requestedEngine('claude')).toBe('claude')
    expect(() => requestedEngine('gemini')).toThrow(UnknownEngineError)
  })

  it('falls back to the default main agent only for a preference', () => {
    expect(storedDefaultEngine(undefined)).toBe('claude')
    expect(storedDefaultEngine('codex')).toBe('codex')
    expect(storedDefaultEngine('future-engine')).toBe('claude')
  })
})
