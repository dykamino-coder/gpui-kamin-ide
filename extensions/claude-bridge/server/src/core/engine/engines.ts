// ============================================================================
// Registry of the agent engines this Bridge server can run.
//
// Engine tables built here (names, tool prefixes) are keyed by AgentEngineId,
// so the compiler reports a registered engine missing from them. That holds
// only for such tables: a branch like `engine === 'codex' ? … : …` elsewhere
// still sends a newly registered engine down the other branch unnoticed.
// Engine ids are read where data comes in (conversation manifest, transcript
// line, client message), so code past that point holds a registered engine.
//
// Reading a stored or received engine id has three outcomes, kept apart:
//   - absent: data written before engines were recorded (old Claude chats and
//     clients): it is Claude, as it always was;
//   - known: a registered engine;
//   - unknown: a value this server does not run (a newer server's chat, a typo,
//     a hostile client). It is refused, never run as Claude.
// ============================================================================

import type { AgentEngineId } from '../../shared/agent-events'

export interface EngineDescriptor {
  readonly id: AgentEngineId
  /** The product name users know the engine by. */
  readonly displayName: string
  /** How the engine's model calls Bridge's MCP tools: `<prefix><tool>`. Claude
   *  reads the `user-tools` server of its .mcp.json (pty/session-settings.ts),
   *  codex the `bridge` server of its thread config (codex/config-toml.ts). */
  readonly mcpToolPrefix: string
  /** Экспериментальные движки доступны только после явного включения владельцем. */
  readonly enabled?: () => boolean
}

const DESCRIPTORS: { readonly [K in AgentEngineId]: EngineDescriptor & { readonly id: K } } = {
  claude: { id: 'claude', displayName: 'Claude', mcpToolPrefix: 'mcp__user-tools__' },
  codex: { id: 'codex', displayName: 'ChatGPT', mcpToolPrefix: 'mcp__bridge__' },
  antigravity: {
    id: 'antigravity',
    displayName: 'Antigravity',
    mcpToolPrefix: 'mcp__bridge__',
    enabled: () => process.env.BRIDGE_ANTIGRAVITY_ENABLED === '1',
  },
}

/** Registered engines, in the order fallbacks consider them. */
export const AGENT_ENGINES: readonly AgentEngineId[] = Object.freeze(Object.keys(DESCRIPTORS) as AgentEngineId[])
/** Engine of data that records none (written before engines were recorded). */
export const LEGACY_AGENT_ENGINE: AgentEngineId = 'claude'
/** Main agent of a user who has not chosen one. */
export const DEFAULT_AGENT_ENGINE: AgentEngineId = 'claude'

export function isAgentEngineId(value: unknown): value is AgentEngineId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DESCRIPTORS, value)
}

export function engineDescriptor(engine: AgentEngineId): EngineDescriptor {
  return DESCRIPTORS[engine]
}

export function engineDisplayName(engine: AgentEngineId): string {
  return DESCRIPTORS[engine].displayName
}

export function engineEnabled(engine: AgentEngineId): boolean {
  return DESCRIPTORS[engine].enabled?.() ?? true
}

export type ParsedEngineId =
  { kind: 'absent' } | { kind: 'known'; engine: AgentEngineId } | { kind: 'unknown'; value: string }

export function parseEngineId(value: unknown): ParsedEngineId {
  if (value === undefined || value === null) return { kind: 'absent' }
  if (isAgentEngineId(value)) return { kind: 'known', engine: value }
  return { kind: 'unknown', value: printable(value) }
}

/** Bounded, single-line form of a foreign value for messages and logs. */
function printable(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return text.replace(/[\x00-\x1f\x7f]/g, '?').slice(0, 64)
}

export class UnknownEngineError extends Error {
  constructor(readonly engine: string) {
    super(`Unknown agent engine "${engine}"; this Bridge server runs ${AGENT_ENGINES.join(', ')}`)
    this.name = 'UnknownEngineError'
  }
}

/** An engine a client asks for: none (older clients send no engine), a
 *  registered one, or — for any other value — UnknownEngineError. */
export function requestedEngine(value: unknown): AgentEngineId | undefined {
  const parsed = parseEngineId(value)
  if (parsed.kind === 'unknown') throw new UnknownEngineError(parsed.value)
  return parsed.kind === 'known' ? parsed.engine : undefined
}

/** The engine of stored data: absent means legacy Claude, unknown throws. */
export function engineOrLegacy(value: unknown): AgentEngineId {
  const parsed = parseEngineId(value)
  if (parsed.kind === 'known') return parsed.engine
  if (parsed.kind === 'absent') return LEGACY_AGENT_ENGINE
  throw new UnknownEngineError(parsed.value)
}
