// A rewind the journal holds at once. Claude Code (2.1.354, live) writes nothing about `/rewind`
// before the next message: until then its file still ends in the turns that were dropped, for
// Bridge and for a CLI that resumes the chat. A notice the model never reads is stored there and
// then, behind the last message kept, and names the first one dropped.

/** The first message this swap drops; undefined when it is no rewind.
 * @param {import('claude-code').EngineInterface} $ @param {{id?: string, messages?: readonly unknown[]}} load */
export async function firstDropped($, { id, messages }) {
  if (id === undefined || messages === undefined) return undefined
  const rows = await $.session.messages({ id }).catch(() => undefined)
  return Array.isArray(rows) ? rows[messages.length]?.handle : undefined
}

/** The rewind has happened. The server reads this row (packages/client/session/rewind-row.ts).
 * @param {import('claude-code').EngineInterface} $ @param {string} from */
export async function storeRewind($, from) {
  await $.session
    .append({ message: { type: 'system', name: 'kamin-bridge.rewind', content: [], data: { from } } })
    .catch(() => {})
}
