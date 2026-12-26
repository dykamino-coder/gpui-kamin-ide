import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { serverFetch } from '../../../lib/server-fetch'
import { isBrowserHost } from '../../../lib/webview-api'
import { showToast } from '../../../signals/toasts'
import { PanelError } from '../../ui/PanelError'
import { Switch } from '../../ui/Switch'
import { SettingsSection } from './SettingsSection'
import { serverHttpUrl, type TokenIdentity } from './useTokenIdentity'

interface Streaming {
  enabled: boolean
  showSideQuests: boolean
  showThinkingStream: boolean
}

const DEFAULTS: Streaming = { enabled: true, showSideQuests: false, showThinkingStream: true }

/** How answers stream into the chat, for the person the token belongs to. */
export function StreamingSettings({ serverUrl, identity }: { serverUrl: string; identity: TokenIdentity }): JSX.Element {
  return (
    <SettingsSection title="Live Response Streaming">
      {identity.state === 'failed' && <PanelError message={identity.failed!} onRetry={identity.retry} kept />}
      {(identity.state === 'none' || identity.state === 'checking') && (
        <div role="status" style="font-size:var(--fs-xs);color:var(--text-muted);padding:6px 0">
          {identity.state === 'checking' ? 'Checking the token…' : 'Streaming preferences are per-user. Connect with a valid token to configure.'}
        </div>
      )}
      {identity.state === 'known' && <StreamingSwitches key={identity.id} serverUrl={serverUrl} tokenId={identity.id!} />}
    </SettingsSection>
  )
}

function StreamingSwitches({ serverUrl, tokenId }: { serverUrl: string; tokenId: string }): JSX.Element {
  const bridge = useBridge()
  const browserHost = isBrowserHost()
  const [streaming, setStreaming] = useState(DEFAULTS)
  const [state, setState] = useState<'loading' | 'saving' | 'ready' | 'failed'>('loading')
  const [failed, setFailed] = useState('')
  const [attempt, setAttempt] = useState(0)

  async function ask(init?: { method: string; body: string }): Promise<unknown> {
    const answer = await serverFetch(ownErrors(bridge), serverHttpUrl(serverUrl), `/api/dashboard/tokens/${encodeURIComponent(tokenId)}/streaming-settings`, init)
    if (!answer.ok) throw new Error(answer.error || `HTTP ${answer.status}`)
    return answer.data
  }

  useEffect(() => {
    let current = true
    setState('loading')
    ask().then((saved) => {
      if (!current) return
      const known = Object.entries((saved ?? {}) as object).filter(([name, value]) => name in DEFAULTS && typeof value === 'boolean')
      setStreaming({ ...DEFAULTS, ...Object.fromEntries(known) })
      setState('ready')
    }, (error) => {
      if (!current) return
      setFailed(errorText(error))
      setState('failed')
    })
    return () => { current = false }
  }, [bridge, serverUrl, attempt])

  /** Shown at once; back as it was when the server did not take it. */
  async function save(next: Partial<Streaming>): Promise<void> {
    const before = streaming
    setStreaming({ ...before, ...next })
    setState('saving')
    try {
      await ask({ method: 'PUT', body: JSON.stringify(next) })
    } catch (error) {
      setStreaming(before)
      showToast({ type: 'error', title: 'Setting not saved', message: `It is back as it was: ${errorText(error)}` })
    }
    setState('ready')
  }

  if (state === 'failed') return <PanelError message={failed} onRetry={() => setAttempt((n) => n + 1)} kept />
  const disabled = state !== 'ready'
  return (
    <>
      <Switch
        checked={streaming.enabled}
        disabled={disabled}
        onChange={(enabled) => void save({ enabled })}
        label="Stream responses word-by-word"
        description={browserHost ? 'Show assistant text as it arrives from the agent in the workspace container.' : 'Show assistant text as it arrives from Anthropic, like in CLI REPL. Bridge runs a per-session local TLS proxy to capture API responses.'}
      />
      {streaming.enabled && (
        <div style="margin-left:38px;margin-top:6px">
          <Switch
            checked={streaming.showThinkingStream}
            disabled={disabled}
            onChange={(showThinkingStream) => void save({ showThinkingStream })}
            label="Stream thinking blocks"
            description="Render extended-thinking content live as it generates."
          />
          <Switch
            checked={streaming.showSideQuests}
            disabled={disabled}
            onChange={(showSideQuests) => void save({ showSideQuests })}
            label="Show side-quest streams"
            description="Title generation, sub-agents, hook calls. Usually noise — off by default."
          />
        </div>
      )}
      <div style="margin-top:10px;padding:8px 10px;background:var(--bg-mantle);border:1px solid var(--bg-surface);border-radius:var(--radius-sm);font-size:var(--fs-xs);color:var(--text-muted);line-height:1.5">
        <i class="fas fa-shield" style="margin-right:6px;color:var(--accent-primary)" />
        {browserHost ? 'Streaming runs in the workspace container and continues when this browser page closes. Changes apply to new sessions.' : <>The proxy listens on <code style="color:var(--text-secondary)">127.0.0.1</code>. CA cert is stored at <code style="color:var(--text-secondary)">~/.claude/open-claude-bridge/proxy-ca.pem</code> and trusted only by Bridge-spawned CLI processes (via <code>NODE_EXTRA_CA_CERTS</code>) — your system trust store is not modified. Settings apply to new sessions on next start.</>}
      </div>
    </>
  )
}
