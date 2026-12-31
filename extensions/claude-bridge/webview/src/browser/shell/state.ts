import { signal } from '@preact/signals'
import { invShown, sub } from '../../lib/bridge-transport'
import { workspaceOnline } from '../../signals/connection'
import { errorText } from '../../lib/own-errors'
import { applyShellOperation, defaultShellState, validateShellState, type ShellOperation } from '@kamin/bridge-contracts/workspace-shell'

export const shellState = signal(defaultShellState())
export const shellError = signal('')
/** As the host has it. */
let saved = shellState.value
/** What the person has chosen and the host has not confirmed, in this order. */
let waiting: ShellOperation[] = []
const show = () => { shellState.value = waiting.reduce(applyShellOperation, saved) }
function accept(value: unknown): void {
  const next = validateShellState(value)
  if (next.revision < saved.revision) return
  saved = next
  show()
}
export function connectShell(): () => void {
  const offState = sub('workspace:shell:state', accept)
  const offBack = sub('bridge:reconnected', (tabId?: unknown) => {
    if (tabId === undefined) for (const operation of [...waiting]) save(operation)
  })
  void invShown('workspace:shell:get').then(accept).catch((error) => { shellError.value = `Workspace layout could not be loaded: ${errorText(error)}` })
  return () => { offState(); offBack() }
}
/** The person sees his choice at once; the host saves it and tells the other windows. */
export function updateShell(operation: ShellOperation): void {
  if (!waiting.length) saved = shellState.value
  waiting.push(operation)
  show()
  save(operation)
}
function save(operation: ShellOperation): void {
  const settled = () => { waiting = waiting.filter(other => other !== operation) }
  void invShown('workspace:shell:update', operation).then(value => { settled(); accept(value); shellError.value = '' })
    .catch((error) => {
      // Without a connection the choice stays, and is saved when it is back.
      if (!workspaceOnline.peek()) return
      settled()
      show()
      shellError.value = `Workspace layout could not be saved: ${errorText(error)}`
    })
}
