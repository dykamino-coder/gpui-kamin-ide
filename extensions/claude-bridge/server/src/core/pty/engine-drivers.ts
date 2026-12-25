// ============================================================================
// The driver of every registered engine (engine-driver.ts). The only module
// of the session core that names engine modules: keyed by AgentEngineId, so a
// registered engine without a driver does not compile.
// ============================================================================

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { claudeDriver } from './claude-driver'
import { codexDriver } from './codex-launch'
import { antigravityDriver } from './antigravity-driver'
import type { EngineDriver } from './engine-driver'

const DRIVERS: { readonly [K in AgentEngineId]: EngineDriver } = {
  get claude() {
    return claudeDriver
  },
  get codex() {
    return codexDriver
  },
  get antigravity() {
    return antigravityDriver
  },
}

export function engineDriver(engine: AgentEngineId): EngineDriver {
  return DRIVERS[engine]
}

export function engineDrivers(): readonly EngineDriver[] {
  return Object.values(DRIVERS)
}
