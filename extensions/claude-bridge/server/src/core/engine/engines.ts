// ============================================================================
// Registry of runnable and staged engines administered by this Bridge server.
//
// Engine tables built here (names, capabilities, tool prefixes) are keyed by DashboardEngineId,
// so the compiler reports a registered engine missing from them. That holds
// only for such tables: a branch like `engine === 'codex' ? … : …` elsewhere
// still sends a newly registered engine down the other branch unnoticed, so
// code outside a driver asks the engine's capabilities instead
// (shared/engine-capabilities.ts, guarded by engine-name-branches.test.ts).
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

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { ANTIGRAVITY_DESCRIPTOR } from './antigravity-descriptor'
import { CLAUDE_DESCRIPTOR } from './claude-descriptor'
import { CODEX_DESCRIPTOR } from './codex-descriptor'
import type { EngineDescriptor } from './engine-descriptor'

const DESCRIPTORS: { readonly [K in DashboardEngineId]: EngineDescriptor & { readonly id: K } } = {
  claude: CLAUDE_DESCRIPTOR,
  codex: CODEX_DESCRIPTOR,
  antigravity: ANTIGRAVITY_DESCRIPTOR,
}

/** One inventory for admin cards and accounting filters, including staged engines. */
export const ADMIN_ENGINES: readonly EngineDescriptor[] = Object.freeze(Object.values(DESCRIPTORS))
/** Registered engines, in the order fallbacks consider them. */
export const AGENT_ENGINES: readonly AgentEngineId[] = Object.freeze(
  ADMIN_ENGINES.filter((engine) => engine.runnable).map((engine) => engine.id as AgentEngineId),
)
/** Engine of data that records none (written before engines were recorded). */
export const LEGACY_AGENT_ENGINE: AgentEngineId = 'claude'
/** Main agent of a user who has not chosen one. */
export const DEFAULT_AGENT_ENGINE: AgentEngineId = 'claude'

export function isAgentEngineId(value: unknown): value is AgentEngineId {
  return isDashboardEngineId(value) && DESCRIPTORS[value].runnable
}

export function isDashboardEngineId(value: unknown): value is DashboardEngineId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DESCRIPTORS, value)
}

export function engineDescriptor(engine: DashboardEngineId): EngineDescriptor {
  return DESCRIPTORS[engine]
}

export function engineDisplayName(engine: AgentEngineId): string {
  return DESCRIPTORS[engine].displayName
}

/** A Bridge gateway tool as `target` calls it, from the name any engine's
 *  transcript recorded (every engine calls the same gateway, only the MCP
 *  prefix differs); null when `name` is not a gateway tool. */
export function gatewayToolFor(name: string, target: AgentEngineId): string | null {
  for (const engine of ADMIN_ENGINES) {
    const tool = engine.mcpTool.tool(name)
    if (tool) return DESCRIPTORS[target].mcpTool.name(tool)
  }
  return null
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
