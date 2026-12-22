// ============================================================================
// Auth signals — dashboard authentication state
// ============================================================================

import { signal } from '@preact/signals'
import { TOKEN_KEY, answerError, http, onSignedOut } from '../services/http'

export const isAuthenticated = signal(false)
export const authChecked = signal(false)
export const loginError = signal('')
export const loginLoading = signal(false)

/** Get stored token */
export function getSessionToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

/** Store token */
function setSessionToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

/** Remove stored token */
function clearSessionToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

// Any 401 answer ends the stored session.
onSignedOut(() => {
  isAuthenticated.value = false
  clearSessionToken()
})

/** Check current session against backend */
export async function checkSession(): Promise<void> {
  try {
    const data = (await http().call('dashboard.session')).data as {
      authEnabled?: boolean
      authenticated?: boolean
    } | null
    if (!data || typeof data !== 'object') throw new Error('no session answer')

    if (!data.authEnabled) {
      // Auth not enabled — treat as authenticated
      isAuthenticated.value = true
    } else {
      isAuthenticated.value = data.authenticated === true
      if (!data.authenticated) clearSessionToken()
    }
  } catch {
    // Network error — assume not authenticated if we had a token
    isAuthenticated.value = !getSessionToken()
  } finally {
    authChecked.value = true
  }
}

/** Login with credentials */
export async function login(username: string, password: string): Promise<boolean> {
  loginError.value = ''
  loginLoading.value = true

  try {
    const answer = await http().call('dashboard.login', { json: { username, password } })
    const token = (answer.data as { token?: unknown } | null)?.token
    if (!answer.ok || typeof token !== 'string') {
      loginError.value = answer.ok ? 'Login failed' : answerError(answer)
      return false
    }

    setSessionToken(token)
    isAuthenticated.value = true
    return true
  } catch {
    loginError.value = 'Network error'
    return false
  } finally {
    loginLoading.value = false
  }
}

/** Logout */
export async function logout(): Promise<void> {
  const token = getSessionToken()
  if (token) {
    try {
      await http().call('dashboard.logout')
    } catch {
      /* ignore */
    }
  }
  clearSessionToken()
  isAuthenticated.value = false
}
