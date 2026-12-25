// Whether agy's prompt takes a line now, read off its screen, and the panels
// Bridge closes to get back to it.
import { registeredTimers } from '../utils/registered-timers'
import type { AntigravityChat } from './antigravity-chat'
import { antigravityInputGrammar, antigravitySurveyDismissKey } from './antigravity-permission-mode'
import type { AntigravityStartGuard } from './antigravity-start-guard'
import { inputActivity } from './input-activity'
import { PromptFooter } from './prompt-footer'
import type { TerminalInputScreen } from './terminal-input-screen'

const { setTimeout } = registeredTimers('core.pty.antigravity-prompt')

export function antigravityPrompt(
  chat: AntigravityChat,
  guard: AntigravityStartGuard,
  screen: TerminalInputScreen,
): PromptFooter {
  const footer: PromptFooter = new PromptFooter({
    grammar: antigravityInputGrammar,
    screen,
    changed: () => {
      if (!chat.session || chat.exited) return
      promptSeen(chat, guard, footer)
      inputActivity(chat.session)
    },
    redraw: () => redraw(chat),
  })
  return footer
}

/** The first prompt ends agy's start, also before any status line. */
export function promptSeen(chat: AntigravityChat, guard: AntigravityStartGuard, footer: PromptFooter): void {
  if (guard.isStarted || !footer.ready(0)) return
  guard.started()
  chat.control?.nativeStatus('idle')
}

/** agy asks for a rating over its prompt: Bridge closes each such panel once. */
export function dismissSurveys(
  chat: AntigravityChat,
  screen: TerminalInputScreen,
  write: (key: string) => void,
): () => void {
  let dismissed = 0
  return screen.subscribe((facts) => {
    if (chat.exited || chat.session?.state !== 'running' || !facts.complete || facts.kind !== 'panel') return
    if (facts.panel === dismissed) return
    const key = antigravitySurveyDismissKey(screen.lines)
    if (!key) return
    dismissed = facts.panel
    write(key)
  })
}

// A repaint request is a resize by one column and back: agy redraws its
// whole screen, its footer last.
function redraw(chat: AntigravityChat): void {
  const pty = chat.session?.pty
  const alive = () => chat.session?.state === 'running' && !chat.refused && !chat.exited
  if (!pty || !alive()) return
  const { cols, rows } = pty
  const temporaryCols = Math.max(2, cols - 1)
  // ConPTY can close before its exit event updates session.state.
  const resize = (width: number) => {
    try {
      pty.resize(width, rows)
      return true
    } catch {
      if (!chat.exited && !chat.refused) chat.diagnostic('prompt redraw unavailable')
      return false
    }
  }
  if (!resize(temporaryCols)) return
  setTimeout(() => {
    if (alive() && pty.cols === temporaryCols && pty.rows === rows) resize(cols)
  }, 60).unref()
}
