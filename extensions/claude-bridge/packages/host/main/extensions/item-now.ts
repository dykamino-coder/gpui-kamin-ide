// What is under an id of the list at this moment.
import type { ExtensionAction } from '@kamin/bridge-contracts/extension-review'
import { connectorItems } from './connector-items'
import { missing, ownComponent } from './extension-ids'
import { connectorPrint } from './fingerprint'
import type { OperationSources } from './operation-sources'
import { componentPrint } from './own-components'
import { reviewItem, type Reviewed } from './review'

/** The manager's id of the connector with this id in the list. */
export const connectorNow = (id: string, { connectors, folder }: Pick<OperationSources, 'connectors' | 'folder'>): string | undefined =>
  connectorItems(connectors.getServers(), folder()).find(({ item }) => item.id === id)?.server

/** Something that is no plugin, as the person is shown it before a change. */
export async function itemNow(action: ExtensionAction, id: string, sources: OperationSources): Promise<Omit<Reviewed, 'same'>> {
  const item = (await sources.extensions.refreshed()).items.find((one) => one.id === id)
  if (!item) throw missing(id)
  const place = connectorNow(id, sources)
  const server = sources.connectors.getServers().find((one) => one.id === place)
  return { review: reviewItem(action, item, server), print: server ? connectorPrint(server) : await componentPrint(...ownComponent(id)) }
}
