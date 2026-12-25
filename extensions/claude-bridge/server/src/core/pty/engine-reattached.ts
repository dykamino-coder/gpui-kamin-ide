import type { EngineDriver } from './engine-driver'
import { publishClaudePermissions } from './claude-permissions'
import { codexBinding } from './codex-bindings'
import { sessionUsagePublisher } from './usage-publisher'

export const claudeReattached: EngineDriver['reattached'] = (session, phase) => {
  if (phase === 'bound') sessionUsagePublisher(session).resend()
  else publishClaudePermissions(session)
}

export const codexReattached: EngineDriver['reattached'] = (session, phase) => {
  if (phase === 'ready') codexBinding(session)?.pushPlanLimits()
}

export const antigravityReattached: EngineDriver['reattached'] = (session, phase) => {
  if (phase === 'bound') sessionUsagePublisher(session).resend()
  else publishClaudePermissions(session)
}
