/** Provider-neutral device login and account administration response. */
export interface EngineAccountError {
  kind:
    'login-required' | 'unauthorized' | 'proxy-auth' | 'proxy-denied' | 'region-blocked' | 'tls' | 'network' | 'other'
  message: string
  detail: string
}

export interface EngineDeviceLogin {
  loginId: string
  verificationUrl: string
  userCode: string
  startedAt: number
}

export interface EngineAccountStatus {
  loggedIn: boolean
  email: string | null
  planType: string | null
  accountType: string | null
  pendingLogin: EngineDeviceLogin | null
  error: EngineAccountError | null
  checkFailed?: boolean
}
