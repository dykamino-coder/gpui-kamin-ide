// Driver-declared information panels are terminal UI, never chat input.
import { randomUUID } from 'node:crypto'
import type { PtySession } from './types'
import { engineDriver } from './engine-drivers'
import { publishSubmission } from './submission-receipts'

interface LocalReceipt {
  id: string
  text: string
  state: 'sending' | 'read'
  cancelable: false
  createdAt: number
  committed?: boolean
  localResponse?: string
  localResponseKind?: 'session-help'
  localResponseEngine?: PtySession['engine']
  navigation?: import('../../shared/navigation').NavigationPanel
}
const responses = new WeakMap<PtySession, Map<string, LocalReceipt>>()
const sources = new WeakMap<PtySession, Map<object, Promise<string | undefined>>>()
const terminalOnly = 'This command is available only in the terminal. Open the terminal to use it.'

function emit(session: PtySession, receipt: LocalReceipt): void {
  publishSubmission(session, { type: 'session:submission', sessionId: session.id, ...receipt })
}

/** True also while the source is pending: duplicate IDs never run it twice. */
export function localCommandResponse(session: PtySession, text: string, id: string = randomUUID()): boolean {
  const previous = responses.get(session)?.get(id)
  if (previous) {
    emit(session, previous)
    return true
  }
  const name = /^\s*\/([\w-]+)(?:\s|$)/.exec(text)?.[1]
  const navigate = name === 'rewind' && session.engine ? engineDriver(session.engine).navigation : undefined
  const command = name && session.engine ? engineDriver(session.engine).informationCommands?.[name] : undefined
  if (!command?.opensPanel && !navigate) return false
  let items = responses.get(session)
  if (!items) responses.set(session, (items = new Map()))
  if (items.size >= 256) {
    const settled = [...items].find(([, item]) => item.committed)
    if (settled) items.delete(settled[0])
    else {
      emit(session, {
        id,
        text,
        state: 'read',
        cancelable: false,
        createdAt: Date.now(),
        committed: true,
        localResponse: terminalOnly,
      })
      return true
    }
  }
  const receipt: LocalReceipt = { id, text, state: 'sending', cancelable: false, createdAt: Date.now() }
  items.set(id, receipt)
  emit(session, receipt)
  if (navigate) {
    void navigate(session, text.replace(/^\s*\/rewind\s*/, ''), id).then(
      (panel) => finishNavigation(panel),
      (error) =>
        finishNavigation({
          title: 'Return to a prompt',
          detail: String(error instanceof Error ? error.message : error),
        }),
    )
    return true
  }
  function finishNavigation(panel: import('../../shared/navigation').NavigationPanel): void {
    Object.assign(receipt, { state: 'read', committed: true, localResponse: panel.detail, navigation: panel })
    emit(session, receipt)
  }
  if (!command) return true
  if (command.source === 'session-menu') {
    Object.assign(receipt, {
      state: 'read',
      committed: true,
      localResponse: 'Conversation help',
      localResponseKind: 'session-help',
      localResponseEngine: session.engine,
    })
    emit(session, receipt)
    return true
  }
  // Fixed, driver-owned invocation: never interpolate command arguments into a shell.
  const timeout = setTimeout(() => finish(terminalOnly), 6000)
  timeout.unref()
  let reads = sources.get(session)
  if (!reads) sources.set(session, (reads = new Map()))
  let source = reads.get(command)
  if (!source) {
    source = Promise.resolve().then(() => command.read?.(session))
    reads.set(command, source)
  }
  void source.then(
    (content) => finish(content?.trim() || terminalOnly),
    () => finish(terminalOnly),
  )
  function finish(content: string): void {
    if (receipt.committed) return
    clearTimeout(timeout)
    // Share only in-flight reads. A temporary failure (or a changed session
    // catalog) must not decide the result of every later command in this CLI.
    if (command && reads && reads.get(command) === source) reads.delete(command)
    Object.assign(receipt, { state: 'read', committed: true, localResponse: content })
    emit(session, receipt)
  }
  return true
}

export function replayLocalCommands(session: PtySession): string[] {
  const items = responses.get(session)
  if (!items) return []
  // The common receipt journal publishes the reattach snapshot exactly once.
  return [...items.keys()]
}
