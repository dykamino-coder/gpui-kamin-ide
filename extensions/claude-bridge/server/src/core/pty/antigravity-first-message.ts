// Bridge's tools are loaded in agy before the first message reaches it.
//
// agy 1.5.20 connects the MCP servers of .agents/mcp_config.json while a
// turn is being prepared, and the turn does not wait for them (its
// non-blocking turn load): the first message of every agy process reached
// the model without Bridge's tools (live turns 8–11). Its `/mcp` panel loads
// the same servers into the same manager at once (store.ReloadMcpConfig in
// its binary), and a later turn finds the gateway loaded ("Server %s already
// loaded, skipping"). So before the first message reaches agy, Bridge opens
// the panel at agy's prompt, waits until this agy has listed the gateway's
// tools, and closes it; no model turn is spent (live probe 01.12: tools/list
// 0.34 s after `/mcp`, the panel closed by Esc, then typed text reached the prompt).
// The panel is closed only once it shows the loaded server: an Esc while it
// still loads only cancels that step, the panel stays and takes the message
// (live turn 12). The message goes on when agy's prompt footer is back.
import { AGY_PROMPT_READY, AGY_STARTUP_TIMEOUT_MS } from '../engine/antigravity-cli'
import { warnLog } from '../logging'
import { AGY_MCP_SERVER, type AntigravityChat } from './antigravity-chat'
import {
  AGY_NOT_SENT,
  ANTIGRAVITY_PANEL_STUCK,
  ANTIGRAVITY_TOOLS_UNAVAILABLE,
  abortedAs,
} from './antigravity-preparation-errors'
import type { ScreenText } from './antigravity-screen-text'
import type { AntigravityStartGuard } from './antigravity-start-guard'
import { mcpLoadMs } from './antigravity-startup-limits'
import { bridgeWrite } from './bridge-command-journal'
import { whenMcpToolsListed } from './mcp-tools-listed'
import type { PreparationControl, PreparationOutcome } from './session-input-coordinator'
import { sendToClient } from './session-io'

/** The gateway's row in agy 1.5.20's /mcp panel once it is loaded (live 01.12). */
const MCP_LOADED = `✓ ${AGY_MCP_SERVER}`
/** Bounds one Esc's wait for agy's prompt to be drawn again (a single redraw). */
const PANEL_CLOSE_MS = 1000

/** Settles how the held first message goes on (PreparationOutcome): `drop`
 *  when agy's screen is not back at its prompt (the chat is told why, gets its
 *  text back, and agy is stopped); `again` after a Ctrl+C before the tools
 *  loaded, so the next message is prepared too. */
export async function loadBridgeTools(
  chat: AntigravityChat,
  guard: AntigravityStartGuard,
  screen: ScreenText,
  prompt: Promise<boolean>,
  control: PreparationControl,
): Promise<PreparationOutcome> {
  const session = chat.session!
  // Teardown or the CLI's exit: Bridge types nothing more into agy.
  const ended = AbortSignal.any([control.ended, chat.ended])
  const over = () => ended.aborted || chat.refused
  // Ctrl+C stops the waits for the gateway, not the closing of the panel.
  const waiting = AbortSignal.any([ended, control.cancelled])
  const limit = mcpLoadMs ?? AGY_STARTUP_TIMEOUT_MS
  const fail = (error: string): PreparationOutcome => {
    guard.stop(error, error, {}, () => showNotSent(chat, control.held()))
    return 'drop'
  }
  const toolsUnavailable = (detail: Record<string, string>): PreparationOutcome => {
    chat.diagnostic('bridge tools not loaded before the first message', detail)
    return fail(ANTIGRAVITY_TOOLS_UNAVAILABLE)
  }
  const closePanel = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      // Checked before the waiter exists: no wait outlives the session.
      if (over()) return false
      const footer = screen.next(AGY_PROMPT_READY, mcpLoadMs ?? PANEL_CLOSE_MS, ended)
      session.pty.write('\x1b')
      if (await footer) return true
    }
    return false
  }
  const seen = await Promise.race([prompt, abortedAs(waiting, false)])
  if (over()) return 'drop'
  // Nothing typed yet, so the screen is agy's own.
  if (control.cancelled.aborted) return 'again'
  if (!seen) return toolsUnavailable({ prompt: 'not seen' })
  // agy can miss the initial panel refresh while its MCP manager starts.
  // Share the original wait budget across two opens. Only retry from the
  // confirmed prompt, before any held message has reached the CLI.
  const first = limit < 2000 ? limit : Math.max(1000, Math.floor(limit / 3))
  for (let pass = 0; ; pass++) {
    const budget = pass === 0 ? first : limit - first
    const listed = whenMcpToolsListed(session, budget, waiting)
    const shown = screen.next(MCP_LOADED, budget, waiting)
    // Ctrl+U first: keys typed after an earlier Ctrl+C may sit at the prompt.
    bridgeWrite(session.id, '\x15/mcp\r', 'mcp-check', (t) => {
      session.pty.write(t)
      return true
    })
    // Both resolve false once Ctrl+C stops the waits.
    const [listedOk, shownOk] = await Promise.all([listed, shown])
    const loaded = listedOk && shownOk
    const back = await closePanel()
    if (over()) return 'drop'
    if (!back) {
      // agy's panel is still open: Enter there opens a server action ([Restart],
      // live turn 12), so the message is not typed into it.
      chat.diagnostic('agy panel did not close; first message not sent', { listed: String(loaded) })
      warnLog('Antigravity did not return to its prompt after /mcp', { sessionId: session.id })
      return fail(ANTIGRAVITY_PANEL_STUCK)
    }
    if (control.cancelled.aborted && !loaded) return 'again'
    if (loaded) return 'done'
    if (pass === 1 || first === limit) return toolsUnavailable({ listed: String(listedOk), shown: String(shownOk) })
    chat.diagnostic('retrying MCP panel from prompt', { listed: String(listedOk), shown: String(shownOk) })
  }
}

/** The messages that were held go to the chat's console, to send again. */
function showNotSent({ session }: AntigravityChat, held: string[]): void {
  if (!session || !held.length) return
  sendToClient(session.ws, {
    type: 'session:output',
    sessionId: session.id,
    data: `\r\n${AGY_NOT_SENT}\r\n${held.join('\r\n\r\n').replace(/\r?\n/g, '\r\n')}\r\n`,
  })
}
