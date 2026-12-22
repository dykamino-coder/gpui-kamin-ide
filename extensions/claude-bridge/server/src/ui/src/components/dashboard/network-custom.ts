// The "check any address" input of the Network check: what the form shows for
// the typed text, the request state and the last custom run.
import { parseCustomAddress, type NetworkCustomSnapshot } from '../../../../shared/network-check'

export const CUSTOM_ADDRESS_KEY = 'bridge.networkCheck.customAddress'

export type CustomView =
  | { kind: 'empty' }
  | { kind: 'invalid'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'running'; done: number; total: number }
  | { kind: 'result'; snapshot: NetworkCustomSnapshot }

export interface CustomState {
  /** A message from the last submit: invalid input or a failed request. */
  invalid: string
  failed: string
  snapshot: NetworkCustomSnapshot | null
}

export function customView(state: CustomState): CustomView {
  if (state.invalid) return { kind: 'invalid', message: state.invalid }
  if (state.failed) return { kind: 'failed', message: state.failed }
  const snapshot = state.snapshot
  if (!snapshot?.id || !snapshot.groups.length) return { kind: 'empty' }
  const rows = snapshot.groups.flatMap((group) => group.rows)
  if (snapshot.running)
    return { kind: 'running', done: rows.filter((row) => row.state === 'done').length, total: rows.length }
  return { kind: 'result', snapshot }
}

/** The input's own check before a request: the same rule the server applies. */
export function customInputError(text: string): string {
  const parsed = parseCustomAddress(text)
  return 'error' in parsed ? parsed.error : ''
}

/** The server's refusal text of a custom start, or a generic failure. */
export function customRefusal(data: unknown, status: number): { invalid: string } | { failed: string } {
  const message = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : ''
  return status === 400 && message
    ? { invalid: message }
    : { failed: message || `Unable to check the address (HTTP ${status}). Try again.` }
}

export function savedCustomAddress(storage: Pick<Storage, 'getItem'> | undefined): string {
  try {
    return storage?.getItem(CUSTOM_ADDRESS_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveCustomAddress(storage: Pick<Storage, 'setItem'> | undefined, text: string): void {
  try {
    storage?.setItem(CUSTOM_ADDRESS_KEY, text)
  } catch {
    /* Private mode: the address is simply not remembered. */
  }
}
