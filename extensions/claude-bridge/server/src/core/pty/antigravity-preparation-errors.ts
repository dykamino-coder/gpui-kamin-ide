/** What a chat is told when agy's screen did not come back to its prompt after
 *  Bridge opened agy's /mcp panel: the message is not typed into that screen. */
export const ANTIGRAVITY_PANEL_STUCK =
  'Antigravity did not return to its prompt after Bridge loaded its tools, so your message was not sent. ' +
  'Start the chat again; if it repeats, ask an administrator to check the Antigravity CLI on this Bridge server.'
export const AGY_NOT_SENT = '[Bridge: not sent to Antigravity — your message, to send again:]'
/** `value` once `signal` aborts (at once when it already has). */
export const abortedAs = <T>(signal: AbortSignal, value: T) =>
  new Promise<T>((resolve) => {
    if (signal.aborted) resolve(value)
    else signal.addEventListener('abort', () => resolve(value), { once: true })
  })
export const ANTIGRAVITY_TOOLS_UNAVAILABLE =
  'Your message was not sent because Bridge tools were not loaded in Antigravity. Start the chat again to retry.'
