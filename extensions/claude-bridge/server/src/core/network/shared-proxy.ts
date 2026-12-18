// One Bridge-local intercepting proxy shared by every engine process that is not
// per-session intercepted (Codex today): its traffic reaches the network the
// same way Claude's does, under Bridge's one upstream policy.
import { startNativeMitm, type NativeMitmHandle } from '../proxy/native-mitm'
import { claudeUpstreamProxy } from './transport'
import { setSharedInterception } from './shared-interception'

let starting: Promise<NativeMitmHandle> | undefined

function upstream(): string | undefined {
  const url = claudeUpstreamProxy()
  return url && !url.startsWith('http://127.0.0.1') ? url : undefined
}

export function startSharedNetworkProxy(): Promise<NativeMitmHandle> {
  starting ??= startNativeMitm({
    ptySessionId: 'shared-engine-proxy',
    onEntryUpdate: () => {},
    // Read per request, so a changed proxy setting applies without a restart.
    get upstreamProxyUrl() {
      return upstream()
    },
  }).then(
    (handle) => {
      setSharedInterception({ port: handle.port, caCertPath: handle.caCertPath })
      return handle
    },
    (error) => {
      starting = undefined
      throw error
    },
  )
  return starting
}

export async function stopSharedNetworkProxy(): Promise<void> {
  const handle = await starting?.catch(() => undefined)
  starting = undefined
  setSharedInterception(undefined)
  await handle?.stop()
}

/** Server start: without the shared proxy, engines reach the upstream proxy themselves. */
export async function startEngineProxy(): Promise<void> {
  await startSharedNetworkProxy().catch((error) => console.warn('[bridge] shared engine proxy not started:', error))
}
