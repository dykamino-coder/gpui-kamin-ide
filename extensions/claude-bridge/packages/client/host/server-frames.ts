// The dispatch of a tab's server frames (HandlerCtx is its port).
import { infoFrame } from './info-frames.js'
import type { ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import { sessionFrame } from './session-frames.js'
import { transcriptFrame } from './transcript-frames.js'

export { trimJsonlCache } from './transcript-frames.js'

/** Routes one server frame to the tab; unknown frames are ignored. */
export function handleServerMessage(msg: ServerFrame, ctx: ReadyHandlerCtx): void {
  void (transcriptFrame(msg, ctx) || sessionFrame(msg, ctx) || infoFrame(msg, ctx))
}
