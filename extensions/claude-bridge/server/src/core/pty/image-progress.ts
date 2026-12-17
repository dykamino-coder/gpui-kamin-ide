import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'

/** One transient status per session, including concurrent image calls.
 * Never put prompts or partial image bytes in a stream snapshot. */
export class ImageProgress {
  private readonly pending = new Set<string>()

  observe(session: PtySession, event: AgentEvent): void {
    switch (event.kind) {
      case 'image.started':
        this.pending.add(event.id)
        break
      case 'message.assistant':
        if (!event.image) return
        this.pending.delete(event.id)
        break
      case 'notice':
        if (!event.imageId) return
        this.pending.delete(event.imageId)
        break
      case 'turn.completed':
      case 'session.exited':
        this.pending.clear()
        break
      default:
        return
    }
    this.update(session, this.pending.size > 0)
  }

  update(session: PtySession, active: boolean): void {
    if (active === (session.generatingImage ?? false)) return
    session.generatingImage = active
    resendImageProgress(session)
  }
}

/** Reattach can miss either edge. Sessions that never generated an image stay silent. */
export function resendImageProgress(session: PtySession): void {
  if (session.generatingImage === undefined) return
  sendToClient(session.ws, {
    type: 'streaming:entry',
    sessionId: session.id,
    entry: {
      type: 'assistant',
      uuid: 'progress:image',
      timestamp: new Date().toISOString(),
      message: { id: 'progress:image', role: 'assistant', content: [] },
      __imageGeneration: true,
      __streaming: session.generatingImage,
    },
  })
}
