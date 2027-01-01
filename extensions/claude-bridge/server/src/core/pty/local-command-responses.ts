// Driver-declared information panels are terminal UI, never chat input.
import { randomUUID } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { engineDriver } from './engine-drivers'
import { publishSubmission } from './submission-receipts'
import { ADMIN_ENGINES, engineDescriptor } from '../engine/engines'
import { componentInvocation } from './user-components'
import { pickTyped, settingsCommand } from './typed-settings'
import { registeredTimers } from '../utils/registered-timers'
import { errorText } from '@kamin/bridge-contracts/error-text'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.local-command-responses')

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
  navigation?: import('@kamin/bridge-submissions/navigation').NavigationPanel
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
  const settings = settingsCommand(session, text)
  const unavailable = !command && !navigate && name && unavailableCommand(session, name, text)
  if (!command?.opensPanel && !navigate && !settings && !unavailable) return false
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
  if (unavailable) {
    Object.assign(receipt, { state: 'read', committed: true, localResponse: unavailable })
    emit(session, receipt)
    return true
  }
  if (settings) {
    const answered = (localResponse: string) => {
      Object.assign(receipt, { state: 'read', committed: true, localResponse })
      emit(session, receipt)
    }
    void pickTyped(session, settings).then(answered, (error: Error) => answered(`Not changed: ${error.message}`))
    return true
  }
  if (navigate) {
    void navigate(session, text.replace(/^\s*\/rewind\s*/, ''), id).then(
      (panel) => finishNavigation(panel),
      (error) =>
        finishNavigation({
          title: 'Return to a prompt',
          detail: errorText(error),
        }),
    )
    return true
  }
  function finishNavigation(panel: import('@kamin/bridge-submissions/navigation').NavigationPanel): void {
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

/** Every command some engine's chat declares (engines.ts chat.slashCommands). */
const KNOWN_COMMANDS = new Set(
  ADMIN_ENGINES.flatMap((engine) => engine.chat.slashCommands.map((c) => c.name.replace(/^\//, ''))),
)

/** A chat command the session's engine cannot run, answered here instead of
 *  becoming a model turn. Only for an engine without a command line of its
 *  own (its driver declares no input grammar): a CLI answers an unknown
 *  command itself. A name no engine declares is ordinary text ("/usr/bin is
 *  missing"); the engine's own commands and the user's commands go on. */
function unavailableCommand(session: PtySession, name: string, text: string): string | undefined {
  if (!session.engine || engineDriver(session.engine).inputGrammar || !KNOWN_COMMANDS.has(name)) return
  const chat = engineDescriptor(session.engine).chat
  const own = chat.slashCommands.map((c) => c.name.replace(/^\//, ''))
  if (own.includes(name) || componentInvocation(session, text)) return
  return `/${name} is not available in ${engineDescriptor(session.engine).displayName} chats. It was not sent to the model.`
}

export function replayLocalCommands(session: PtySession): string[] {
  const items = responses.get(session)
  if (!items) return []
  // The common receipt journal publishes the reattach snapshot exactly once.
  return [...items.keys()]
}
