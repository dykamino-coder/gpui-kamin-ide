import { useEffect, useRef, useState } from 'preact/compat'
import { api, EngineAccountApiError, type EngineRateLimits } from '../../services/api-client'
import { CodexLimitBars } from './CodexLimitBars'
import { codexAccountEventAt } from '../../signals/server'
import {
  CODEX_POLL_INTERVAL_MS,
  codexCardView,
  runCardAction,
  shouldPollCodexAccount,
  toCodexError,
  type CodexAccountStatus,
  type CodexErrorInfo,
} from './codex-account-model'
import styles from './CodexAccountCard.module.css'

function actionError(error: unknown): CodexErrorInfo {
  return error instanceof EngineAccountApiError
    ? error.info
    : toCodexError(null, (error as Error)?.message ?? String(error))
}

/** Every engine's Sign out asks first: the account is the server's, shared by
 *  every chat, and the button sits where Sign in was a moment ago. */
export function confirmSignOut(displayName: string): boolean {
  return confirm(
    `Sign out of the ${displayName} account?\nChats using this engine will stop working until an administrator signs in again.`,
  )
}

/** Общий контроллер device-code входа; представление карточки находится в EngineCard. */
export function useDeviceAccount(active: boolean, engine: { id: string; displayName: string }) {
  const [status, setStatus] = useState<CodexAccountStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [actionErr, setActionErr] = useState<CodexErrorInfo | null>(null)
  const [copied, setCopied] = useState(false)
  const [showDetail, setShowDetail] = useState(false)
  // Account plan windows; read only while signed in (server returns null otherwise).
  const [limits, setLimits] = useState<EngineRateLimits | null>(null)
  // Drops responses that arrive after a newer request started.
  const seq = useRef(0)

  const refresh = (force = false) => {
    if (!active) return Promise.resolve()
    const id = ++seq.current
    if (force) setRefreshing(true)
    return api
      .getEngineAccount(engine.id, force)
      .then((next) => {
        if (id !== seq.current) return
        setStatus(next)
        setFetchError(null)
        if (!next.loggedIn) return setLimits(null)
        // A failed limits read keeps the card usable; the bars just stay away.
        return api
          .getEngineLimits(engine.id, force)
          .then((r) => id === seq.current && setLimits(r.limits))
          .catch(() => id === seq.current && setLimits(null))
      })
      .catch((error: Error) => {
        if (id === seq.current) setFetchError(error.message)
      })
      .finally(() => {
        if (id !== seq.current) return
        setLoading(false)
        setRefreshing(false)
      })
  }

  useEffect(() => {
    if (active) void refresh()
    return () => {
      ++seq.current
    }
  }, [active, engine.id])

  // Live push from the server when the device login completes or the account changes.
  const eventAt = codexAccountEventAt.value
  useEffect(() => {
    if (active && eventAt > 0) void refresh()
  }, [active, eventAt, engine.id])

  // Fallback while the admin completes the login (e.g. the dashboard socket is down).
  const polling = shouldPollCodexAccount(status)
  useEffect(() => {
    if (!active || (!polling && !status?.loggedIn)) return
    const timer = setInterval(() => void refresh(), polling ? CODEX_POLL_INTERVAL_MS : 60_000)
    return () => clearInterval(timer)
  }, [active, polling, status?.loggedIn, engine.id])

  const run = async (action: () => Promise<unknown>, after?: (result: unknown) => void) => {
    setBusy(true)
    setActionErr(null)
    setShowDetail(false)
    try {
      await runCardAction(action, after)
    } catch (error) {
      setActionErr(actionError(error))
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const signIn = () =>
    run(
      () => api.startEngineLogin(engine.id),
      (login) => {
        setCopied(false)
        // Show the code at once; the follow-up refresh confirms it.
        setStatus((prev) =>
          prev ? { ...prev, error: null, pendingLogin: login as CodexAccountStatus['pendingLogin'] } : prev,
        )
      },
    )
  const cancel = () => run(() => api.cancelEngineLogin(engine.id))
  const signOut = () => {
    if (!confirmSignOut(engine.displayName)) return
    void run(() => api.logoutEngine(engine.id))
  }

  const copyCode = (code: string) => {
    void navigator.clipboard
      ?.writeText(code)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => undefined)
  }

  const view = codexCardView(status, { loading, busy, fetchError, actionError: actionErr })

  return {
    displayName: engine.displayName,
    status,
    loading,
    refreshing,
    busy,
    refresh,
    signIn,
    signOut,
    cancel,
    copyCode,
    copied,
    showDetail,
    setShowDetail,
    view,
    limits,
  }
}

export function DeviceAccountDetails({ account }: { account: ReturnType<typeof useDeviceAccount> }) {
  const { view, showDetail, setShowDetail, copied, copyCode, cancel, limits } = account

  return (
    <>
      {view.error && (
        <div class={styles.error} role="alert">
          <div class={styles.errorMessage}>
            <i class="fa-solid fa-triangle-exclamation" /> {view.error.message}
          </div>
          {view.error.detail && (
            <button type="button" class={styles.detailToggle} onClick={() => setShowDetail(!showDetail)}>
              <i class="fa-solid fa-circle-info" aria-hidden="true" /> {showDetail ? 'Hide details' : 'Details'}
            </button>
          )}
          {showDetail && view.error.detail && <div class={styles.errorDetail}>{view.error.detail}</div>}
        </div>
      )}

      {view.pending && (
        <div class={styles.pending}>
          <div class={styles.hint}>Open the link, sign in to {account.displayName} and enter the code</div>
          <a class={styles.link} href={view.pending.verificationUrl} target="_blank" rel="noopener noreferrer">
            {view.pending.verificationUrl} <i class="fa-solid fa-arrow-up-right-from-square" />
          </a>
          <div class={styles.codeRow}>
            <span class={styles.code}>{view.pending.userCode}</span>
            <button
              type="button"
              class={styles.secondaryBtn}
              onClick={() => copyCode(view.pending!.userCode)}
              title="Copy the one-time code"
            >
              <i class={copied ? 'fa-solid fa-check' : 'fa-regular fa-copy'} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div class={styles.actions}>
            <span class={styles.waiting}>
              <i class="fa-solid fa-spinner fa-spin" /> Waiting for sign-in…
            </span>
            <button type="button" class={styles.secondaryBtn} onClick={cancel} disabled={!view.canCancel}>
              <i class="fa-solid fa-xmark" aria-hidden="true" /> Cancel
            </button>
          </div>
        </div>
      )}

      {view.mode === 'signed-in' && limits && <CodexLimitBars limits={limits} />}
    </>
  )
}
