import { describe, expect, it } from 'vitest'
import {
  AGENT_ENGINES,
  engineDescriptor,
  engineDisplayName,
  engineOrLegacy,
  isAgentEngineId,
  parseEngineId,
  requestedEngine,
  UnknownEngineError,
} from './engines'
import { storedDefaultEngine } from './agent-preferences'

describe('engine registry', () => {
  it('lists the registered engines with their names and tool prefixes', () => {
    expect(AGENT_ENGINES).toEqual(['claude', 'codex'])
    expect(engineDisplayName('claude')).toBe('Claude')
    expect(engineDisplayName('codex')).toBe('ChatGPT')
    expect(engineDescriptor('claude').mcpToolPrefix).toBe('mcp__user-tools__')
    expect(engineDescriptor('codex').mcpToolPrefix).toBe('mcp__bridge__')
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
    expect(parseEngineId('antigravity')).toEqual({ kind: 'unknown', value: 'antigravity' })
    expect(parseEngineId(7)).toEqual({ kind: 'unknown', value: '7' })
    expect(parseEngineId('a\nb'.repeat(40))).toEqual({ kind: 'unknown', value: 'a?b'.repeat(40).slice(0, 64) })
  })

  it('reads absent stored engines as legacy Claude and refuses unknown ones', () => {
    expect(engineOrLegacy(undefined)).toBe('claude')
    expect(engineOrLegacy('codex')).toBe('codex')
    expect(() => engineOrLegacy('antigravity')).toThrow(UnknownEngineError)
    expect(() => engineOrLegacy('antigravity')).toThrow('Unknown agent engine "antigravity"')
  })

  it('takes a client engine request as none, a registered engine, or a refusal', () => {
    expect(requestedEngine(undefined)).toBeUndefined()
    expect(requestedEngine('claude')).toBe('claude')
    expect(() => requestedEngine('gemini')).toThrow(UnknownEngineError)
  })

  it('falls back to the default main agent only for a preference', () => {
    expect(storedDefaultEngine(undefined)).toBe('claude')
    expect(storedDefaultEngine('codex')).toBe('codex')
    expect(storedDefaultEngine('antigravity')).toBe('claude')
  })
})
