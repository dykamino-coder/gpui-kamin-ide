/** A caller-minted tab id, or null when absent. A malformed id is an error:
 *  inventing another id would hand the caller a tab it cannot name. */
export function requestedTabId(id: unknown): string | null {
  if (id === undefined || id === null || id === '') return null
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('tab:create: tabId is malformed')
  return id
}
