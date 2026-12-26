import { tabs } from '../signals/tabs'
import { messageTooLarge } from '@kamin/bridge-contracts/workspace-draft'

/** The size refusal for `message` in `tabId`, measured against the input budget
 *  its server reported (none yet: the server alone decides). */
export function sendSizeRefusal(tabId: string, message: string): string | undefined {
  return messageTooLarge(message, tabs.peek().find((tab) => tab.id === tabId)?.inputBytes)
}
