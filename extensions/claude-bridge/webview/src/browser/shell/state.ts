import { signal } from '@preact/signals'
import { invShown, sub } from '../../lib/bridge-transport'
import { errorText } from '../../lib/own-errors'
import { defaultShellState, validateShellState, type ShellOperation } from '@kamin/bridge-contracts/workspace-shell'

export const shellState = signal(defaultShellState())
export const shellError = signal('')
function accept(value: unknown): void {
  const next = validateShellState(value)
  if (next.revision >= shellState.value.revision) shellState.value = next
}
export function connectShell(): () => void {
  const off = sub('workspace:shell:state', accept)
  void invShown('workspace:shell:get').then(accept).catch((error) => { shellError.value = `Workspace layout could not be loaded: ${errorText(error)}` })
  return off
}
export function updateShell(operation: ShellOperation): void {
  void invShown('workspace:shell:update', operation).then(value => { accept(value); shellError.value = '' })
    .catch((error) => { shellError.value = `Workspace layout could not be saved: ${errorText(error)}` })
}
