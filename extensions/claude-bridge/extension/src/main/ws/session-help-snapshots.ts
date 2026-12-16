// The tab's /help cards (@kamin/bridge-client/host) with this host's command menu text.
import { SessionHelpSnapshots as Snapshots } from '@kamin/bridge-client/host'
import { sessionHelpCard } from '../../../../webview/shared/session-commands'

export class SessionHelpSnapshots extends Snapshots<Parameters<typeof sessionHelpCard>[1]> {
  constructor() { super(sessionHelpCard) }
}