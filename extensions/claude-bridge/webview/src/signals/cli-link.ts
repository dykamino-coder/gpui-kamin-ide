// Tabs whose Claude CLI does not answer Bridge now (server cli-mod-link.ts).
import { signal } from '@preact/signals'
import type { SessionActivityUpdate } from '@kamin/bridge-client/protocol'
import { removeTabValue } from './tab-value'

type CliLink = NonNullable<SessionActivityUpdate['cliLink']>

export const cliLinks = signal<Map<string, CliLink>>(new Map())

export function noteCliLink(tabId: string, link: CliLink | null | undefined): void {
  if (link === null) removeTabValue(cliLinks, tabId)
  else if (link) {
    const shown = cliLinks.peek().get(tabId)
    // Every activity update repeats the state: only a change redraws the chat.
    if (shown?.state === link.state && shown.since === link.since) return
    cliLinks.value = new Map(cliLinks.peek()).set(tabId, link)
  }
}
