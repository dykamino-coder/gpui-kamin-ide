import { LEGACY_ENGINE, type AgentEngine } from './types'

interface Settings {
  engine?: AgentEngine
  model?: string
  effort?: string
}

/** What a session says it runs with. An effort of null means the model runs
 *  without a level, so the previous one goes; a null model is not known yet. */
interface Report {
  engine?: AgentEngine | undefined
  model?: string | null | undefined
  effort?: string | null | undefined
}

/** Partial reports retain only settings owned by the same engine.
 * Explicit undefined fields clear previous values in host and renderer snapshots. */
export function sessionSettings(current: Settings, report: Report): Settings {
  const engine = report.engine ?? current.engine
  const changed = engine !== (current.engine ?? LEGACY_ENGINE) && engine !== undefined
  return {
    engine,
    model: report.model ?? (changed ? undefined : current.model),
    effort: report.effort === null ? undefined : (report.effort ?? (changed ? undefined : current.effort)),
  }
}
