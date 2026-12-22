import type { EngineAccountError, EngineAccountStatus, EngineDeviceLogin } from '@kamin/bridge-contracts/engine-account'
import type { EngineRateLimits } from '../../shared/engine-rate-limits'
import type { DashboardEngine, EngineCardDetails } from '@kamin/bridge-contracts/dashboard-engines'
import type { EngineAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'

export type EngineAuthObservation = DashboardEngine['account'] & {
  observedAt?: string
  snapshot?: Pick<EngineAccountSnapshot, 'email' | 'plan' | 'tokenExpiresAt' | 'signInExpiresAt'>
}

/** Shared read contract; interactive sign-in remains with the CLI driver. */
export interface EngineAdminDriver {
  account(fresh: boolean): Promise<EngineAuthObservation>
  details(fresh: boolean): Promise<EngineCardDetails>
}

export interface EngineTerminalLaunch {
  file: string
  args: string[]
  env?: Record<string, string>
  release?: () => Promise<void>
  observe?: { output(data: string): void; exit(code: number): void }
  /** Typed into the CLI once its output shows `ready` (its input prompt): a slash command of the TUI.
   *  After `timeoutMs` without the prompt the console asks the user to type it. */
  typeWhenReady?: { ready: string; text: string; timeoutMs: number }
}

/** Execution belongs to the registered driver, never to a public capability name. */
export interface EngineAccountDriver {
  status(fresh: boolean): Promise<EngineAccountStatus>
  login(): Promise<EngineDeviceLogin>
  logout(): Promise<void>
  cancel(): Promise<void>
  limits(fresh: boolean): Promise<EngineRateLimits | null>
}

export class EngineAccountActionError extends Error {
  constructor(readonly info: EngineAccountError) {
    super(info.message)
  }
}

export function shellCommand(
  command: string,
  typeWhenReady?: EngineTerminalLaunch['typeWhenReady'],
): () => Promise<EngineTerminalLaunch> {
  return async () => ({
    ...(process.platform === 'win32'
      ? { file: 'cmd.exe', args: ['/d', '/s', '/c', command] }
      : { file: process.env.SHELL || '/bin/bash', args: ['-c', command] }),
    ...(typeWhenReady ? { typeWhenReady } : {}),
  })
}
