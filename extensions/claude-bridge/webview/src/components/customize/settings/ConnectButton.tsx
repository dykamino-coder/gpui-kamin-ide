import { useDialogSave } from '../../ui/useDialogSave'
import { Modal } from '../../ui/Modal'
import { Field, TextInput } from '../../ui/Field'
import type { JSX } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { setConfigAndHandleTokenChange } from '../../../lib/token-change'
import { showToast } from '../../../signals/toasts'
import { serverFetch } from '../../../lib/server-fetch'
import { Button } from '../../ui/Button'
import { errorText, ownErrors } from '../../../lib/own-errors'

interface Props {
  serverUrl: string
  token: string
  onTokenChange: (token: string) => void
  whisperUrl: string
  whisperModel: string
  whisperToken: string
  managed?: boolean
}

interface TestResult {
  ok: boolean
  tokenName?: string
  createdAt?: string
  error?: string
}

export function ConnectButton({ serverUrl, token, onTokenChange, whisperUrl, whisperModel, whisperToken, managed = false }: Props): JSX.Element {
  const bridge = useBridge()
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [testing, setTesting] = useState(false)
  const [showCreateModal, setShowCreateModal] = useState(false)

  const hasToken = !!token.trim()
  const httpUrl = serverUrl.replace(/^ws/, 'http').replace(/\/ws\/session$/, '')

  function saveConfig(tok?: string): void {
    const effective = tok || token
    void setConfigAndHandleTokenChange(bridge, { serverUrl, token: effective, whisperUrl: whisperUrl || undefined, whisperModel: whisperModel || undefined, whisperToken: whisperToken || undefined })
      .catch((error: unknown) => showToast({ type: 'error', title: 'Settings not saved', message: errorText(error) }))
  }

  async function handleTestConnect(): Promise<void> {
    if (!serverUrl) { setTestResult({ ok: false, error: 'Server URL is required' }); return }
    if (!token) { setTestResult({ ok: false, error: 'Token is required' }); return }
    setTesting(true); setTestResult(null)
    try {
      // Resolve the token we hold → its {name, createdAt} without listing every
      // user's raw token (the server no longer returns raw values to non-admins).
      const res = await serverFetch(ownErrors(bridge), httpUrl, '/api/dashboard/tokens/resolve', {
        method: 'POST', body: JSON.stringify({ token }),
      })
      if (res.ok) {
        const match = res.data as { name: string; createdAt: string }
        setTestResult({ ok: true, tokenName: match.name, createdAt: match.createdAt })
        if (!managed) saveConfig()
      } else if (res.status === 404) {
        setTestResult({ ok: false, error: 'Token not found on server' })
      } else {
        throw new Error(res.error || `HTTP ${res.status}`)
      }
    } catch (err) {
      setTestResult({ ok: false, error: errorText(err) })
    } finally { setTesting(false) }
  }

  async function handleNewSession(): Promise<void> {
    if (!serverUrl || !token) return
    try {
      saveConfig()
      const cwd = await ownErrors(bridge).getCwd()
      await ownErrors(bridge).createTab({ serverUrl, token, cwd: cwd || undefined })
      // Keep this settings page open after creating the chat session.
      setTestResult({ ok: true, tokenName: 'Chat created — open the chat panel' })
    } catch (err) {
      setTestResult({ ok: false, error: errorText(err) })
    }
  }

  return (
    <>
      <div style="display:flex;gap:8px;margin-top:4px">
        {hasToken ? (
          <Button variant="primary" icon={testing ? 'fa-spinner fa-spin' : 'fa-plug'} onClick={() => { void handleTestConnect() }} disabled={testing}>
            {testing ? 'Testing…' : 'Test connection'}
          </Button>
        ) : !managed && (
          <Button
            variant="primary"
            icon="fa-key"
            onClick={() => setShowCreateModal(true)}
          >
            Create token
          </Button>
        )}
        {hasToken && !managed && (
          <Button icon="fa-plus" onClick={() => { void handleNewSession() }}>New chat</Button>
        )}
      </div>

      {testResult && (
        <div style={`margin-top:8px;padding:8px 12px;border-radius:var(--radius-sm);font-size:var(--fs-sm);border:1px solid ${testResult.ok ? 'var(--accent-green)' : 'var(--accent-red)'};background:${testResult.ok ? 'var(--bg-tint-green)' : 'var(--bg-tint-orange)'}`}>
          {testResult.ok ? (
            <div style="display:flex;align-items:center;gap:8px">
              <i class="fas fa-circle-check" style="color:var(--accent-green)" />
              <div>
                <div style="color:var(--accent-green);font-weight:600">Connected</div>
                <div style="color:var(--text-muted);font-size:var(--fs-xs);margin-top:2px">
                  Token: <span style="color:var(--text-primary)">{testResult.tokenName}</span>
                  {testResult.createdAt && <> · Created: <span style="color:var(--text-primary)">{new Date(testResult.createdAt).toLocaleDateString('en-US')}</span></>}
                </div>
              </div>
            </div>
          ) : (
            <div style="display:flex;align-items:center;gap:8px">
              <i class="fas fa-circle-xmark" style="color:var(--accent-red)" />
              <span style="color:var(--accent-red)">{testResult.error}</span>
            </div>
          )}
        </div>
      )}

      {showCreateModal && (
        <CreateTokenDialog httpUrl={httpUrl} close={() => setShowCreateModal(false)} created={data => {
          onTokenChange(data.token)
          setShowCreateModal(false)
          setTestResult({ ok: true, tokenName: data.name, createdAt: data.createdAt })
          saveConfig(data.token)
        }} />
      )}
    </>
  )
}

interface CreateTokenProps {
  httpUrl: string
  close: () => void
  created: (data: { token: string; name: string; createdAt: string }) => void
}

function CreateTokenDialog({ httpUrl, close, created }: CreateTokenProps) {
  const bridge = useBridge()
  const input = useRef<HTMLInputElement>(null)
  const [seed, setSeed] = useState('')
  const [typed, setTyped] = useState<string>()
  const name = typed ?? seed
  const { submit, saving, error } = useDialogSave()

  // Подсказка может прийти уже после ввода или повторного открытия.
  useLayoutEffect(() => {
    let active = true
    void bridge.getMachineId().then(id => {
      if (active && typeof id === 'string') setSeed(id)
    }).catch(() => {})
    return () => { active = false }
  }, [])

  function create() {
    if (!name.trim()) return
    return submit(async () => {
      const list = await serverFetch(ownErrors(bridge), httpUrl, '/api/dashboard/tokens')
      if (list.ok && (list.data as Array<{ name: string }>).some(t => t.name === name.trim()))
        throw new Error(`Token "${name.trim()}" already exists`)
      const res = await serverFetch(ownErrors(bridge), httpUrl, '/api/dashboard/tokens', {
        method: 'POST', body: JSON.stringify({ name: name.trim() }),
      })
      if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`)
      return res.data as { token: string; name: string; createdAt: string }
    }, created)
  }

  return (
    <Modal title="Create API Token" size="sm" initialFocus={input} busy={saving} dirty={name !== seed}
      onClose={close} showClose={false} footer={<>
        <Button disabled={saving} onClick={close}>Cancel</Button>
        <Button variant="primary" onClick={create} disabled={saving || !name.trim()}>
          {saving ? 'Creating…' : 'Create'}
        </Button>
      </>}>
      <Field label="Token Name">
        <TextInput type="text" value={name} disabled={saving} inputRef={input}
          onInput={e => setTyped(e.currentTarget.value)}
          onKeyDown={e => { if (e.key === 'Enter') void create() }}
          placeholder="e.g. my-kaminide-client" />
      </Field>
      {error && <div role="alert">{error}</div>}
    </Modal>
  )
}
