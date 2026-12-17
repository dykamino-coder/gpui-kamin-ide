// This host's side of a tab's server-frame dispatch (@kamin/bridge-client/host
// runs it): the protocol checks whose vocabularies KaminIDE owns.
import {
  handleServerMessage as dispatch,
  type FrameRules,
  type HandlerCtx,
  type ReadyHandlerCtx,
  type ServerFrame,
} from '@kamin/bridge-client/host'
import { isCollaborationState } from '@kamin/bridge-contracts/collaboration'
import { switchTimingFields, type EngineSwitchTiming } from '@kamin/bridge-contracts/engine-switch-timing'
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { isAgentEngine } from '../../shared/types'

export { trimJsonlCache, type HandlerCtx } from '@kamin/bridge-client/host'

export const hostFrameRules: FrameRules = {
  isAgentEngine,
  isCollaborationState,
  switchTimingFields: (value) => switchTimingFields(value as EngineSwitchTiming | undefined),
}

export function handleServerMessage(msg: ServerMessage, ctx: HandlerCtx): void {
  ctx.rules ??= hostFrameRules
  dispatch(msg as unknown as ServerFrame, ctx as ReadyHandlerCtx)
}
