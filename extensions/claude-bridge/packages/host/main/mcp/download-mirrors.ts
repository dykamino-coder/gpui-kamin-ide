import { BridgeHttp, bridgeHttpBase } from '@kamin/bridge-client/http'
import { githubReleaseBase } from '@kamin/bridge-contracts/download-mirror'
import { tokenHash } from '../../sync-namespace'

// Read on explicit installation only. A failed policy lookup must not silently
// send downloads to the public internet. Standalone clients have no policy.
export async function readGitHubMirror(serverUrl?: string, token?: string): Promise<string | null> {
  if (!serverUrl && !token) return null
  try {
    if (serverUrl && token) {
      const api = new BridgeHttp(bridgeHttpBase(serverUrl), token, { pinned: true, maxBytes: 8192 })
      const { status, data } = await api.request('/api/sync/' + tokenHash(token) + '/download-mirrors')
      if (status === 200 && data && typeof data === 'object' && 'githubReleasesMirror' in data)
        return githubReleaseBase(data.githubReleasesMirror)
    }
  } catch {
    // Never surface the connection URL, bearer or a response body.
  }
  throw new Error('Cannot read GitHub download settings. Check your connection and update Bridge before retrying.')
}
