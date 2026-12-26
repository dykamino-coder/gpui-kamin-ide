// Whole cards for tests that care only for whose card it is.
import type { ElicitationRequest, PermissionRequest } from '@kamin/bridge-contracts/types'

export const permissionCard = (tabId: string, requestId: string, given: Partial<PermissionRequest> = {}): { tabId: string; request: PermissionRequest } =>
  ({ tabId, request: { requestId, toolName: 'Bash', input: {}, category: 'shell', ...given } })
export const elicitationCard = (tabId: string, requestId: string, given: Partial<ElicitationRequest> = {}): { tabId: string; request: ElicitationRequest } =>
  ({ tabId, request: { requestId, toolName: '', message: '', ...given } })
export const askCard = (tabId: string, requestId: string) => ({ tabId, data: { requestId, question: 'Which one?' } })
