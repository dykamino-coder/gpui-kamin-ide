import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { serverFetch } from '../../../lib/server-fetch'

export interface TokenIdentity {
  state: 'none' | 'checking' | 'known' | 'failed'
  id?: string
  name?: string
  /** Why the server did not say whose token this is. */
  failed?: string
  retry: () => void
}

export const serverHttpUrl = (serverUrl: string): string => serverUrl.replace(/^ws/, 'http').replace(/\/ws\/session$/, '')

const TRIES = 5
const TRY_MS = 4000

/** Whose token the settings hold, as the server knows it. The question goes out
 *  while the page opens, when the host may not answer yet, and an invoke that is
 *  lost then ends only minutes later: each try is short, and there are several. */
export function useTokenIdentity(serverUrl: string, token: string): TokenIdentity {
  const bridge = useBridge()
  const [identity, setIdentity] = useState<Omit<TokenIdentity, 'retry'>>({ state: 'none' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!token || !serverUrl) {
      setIdentity({ state: 'none' })
      return
    }
    setIdentity({ state: 'checking' })
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const wait = (ms: number): Promise<void> => new Promise((resolve) => { timer = setTimeout(resolve, ms) })
    async function ask(): Promise<void> {
      let failed = ''
      for (let tried = 1; tried <= TRIES; tried++) {
        const answer = await Promise.race([
          serverFetch(ownErrors(bridge), serverHttpUrl(serverUrl), '/api/dashboard/tokens/resolve', {
            method: 'POST', body: JSON.stringify({ token }),
          }).catch((error: unknown) => ({ ok: false, status: 0, data: null, error: errorText(error) })),
          wait(TRY_MS).then(() => ({ ok: false, status: 0, data: null, error: 'the server did not answer in time' })),
        ])
        clearTimeout(timer)
        if (cancelled) return
        if (answer.ok) {
          const { id, name } = answer.data as { id?: string; name?: string }
          setIdentity(id ? { state: 'known', id, name } : { state: 'none', name })
          return
        }
        // The server has no such token: asking again cannot help.
        if (answer.status === 404) {
          setIdentity({ state: 'none' })
          return
        }
        failed = answer.error || `HTTP ${answer.status}`
        if (tried < TRIES) await wait(600 * tried)
        if (cancelled) return
      }
      setIdentity({ state: 'failed', failed })
    }
    void ask()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [bridge, token, serverUrl, attempt])

  return { ...identity, retry: () => setAttempt((n) => n + 1) }
}
