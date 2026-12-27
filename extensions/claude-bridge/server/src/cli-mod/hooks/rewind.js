// A rewind the journal holds at once. Claude Code (2.1.354, live) writes nothing about `/rewind`
// before the next message: until then its file still ends in the turns that were dropped, for
// Bridge and for a CLI that resumes the chat. A notice the model never reads is stored there and
// then, behind the last message kept, and names the first one dropped.

/** The first message this swap drops; undefined when it is no rewind. A rewind keeps the first
 * messages of the chat, each as it was. A shorter list of any other kind drops nothing the person
 * went back from: a summary in their place, or a gap between them.
 * @param {import('claude-code').EngineInterface} $
 * @param {{id?: string, messages?: readonly {handle?: string}[]}} load */
export async function firstDropped($, { id, messages }) {
  if (id === undefined || messages === undefined) return undefined
  const rows = await $.session.messages({ id }).catch(() => undefined)
  if (!Array.isArray(rows)) return undefined
  const kept = messages.every(({ handle }, at) => handle !== undefined && handle === rows[at]?.handle)
  return kept ? rows[messages.length]?.handle : undefined
}

/** The rewind has happened. The server reads this row (packages/client/session/rewind-row.ts).
 * @param {import('claude-code').EngineInterface} $ @param {string} from */
export async function storeRewind($, from) {
  await $.session
    .append({ message: { type: 'system', name: 'kamin-bridge.rewind', content: [], data: { from } } })
    .catch(() => {})
}
