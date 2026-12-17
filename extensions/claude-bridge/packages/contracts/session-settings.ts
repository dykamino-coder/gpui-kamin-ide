import { LEGACY_ENGINE, type AgentEngine } from '@kamin/bridge-contracts/types'

interface Settings {
  engine?: AgentEngine
  model?: string
  effort?: string
}

/** Partial reports retain only settings owned by the same engine.
 * Explicit undefined fields clear previous values in host and renderer snapshots. */
export function sessionSettings(current: Settings, report: Settings): Settings {
  const engine = report.engine ?? current.engine
  const changed = engine !== (current.engine ?? LEGACY_ENGINE) && engine !== undefined
  return {
    engine,
    model: report.model ?? (changed ? undefined : current.model),
    effort: report.effort ?? (changed ? undefined : current.effort),
  }
}
