// A Google sign-in link in agy's console: either agy asks to sign in, or a
// reply, a message or the restored history just mentions one. Only agy itself
// can tell them apart, so Bridge asks it before it calls the server's shared
// account signed out: that state refuses every new Antigravity chat.
import { runAntigravityCommand } from './antigravity-catalog'
import { ANTIGRAVITY_SIGN_IN_REQUIRED, antigravityAccount, observeAntigravitySignIn } from './antigravity-home'
import { agySignInAnswer, antigravitySignInLinks } from './antigravity-sign-in-link'
import { ANTIGRAVITY_SIGN_IN_UNVERIFIED, ANTIGRAVITY_START_UNFINISHED } from './antigravity-start'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.antigravity-sign-in-check')
/** A chat waits for the answer with its console held. The command has its own
 *  limit (antigravity-catalog.ts), the commands queued before it do not count. */
export const SIGN_IN_ANSWER_MS = 40_000

/** What a refused chat is told, and whether the refusal proves that the shared
 *  account is signed out, so that later chats are refused too. */
export const SIGN_IN_REFUSALS = {
  output: { error: ANTIGRAVITY_SIGN_IN_REQUIRED, signedOut: true },
  token: { error: ANTIGRAVITY_SIGN_IN_REQUIRED, signedOut: true },
  start: { error: ANTIGRAVITY_START_UNFINISHED, signedOut: false },
  unverified: { error: ANTIGRAVITY_SIGN_IN_UNVERIFIED, signedOut: false },
} as const

let asking: Promise<boolean | null> | undefined

/** Asks agy whether the shared account is signed in; one question at a time.
 *  Null, when agy could not check, changes nothing. */
function confirmAntigravitySignIn(): Promise<boolean | null> {
  asking ??= runAntigravityCommand(['login', '--status'])
    .then(agySignInAnswer, (error: unknown) => agySignInAnswer(error instanceof Error ? error.message : ''))
    .then((signedIn) => {
      if (signedIn !== null) observeAntigravitySignIn(signedIn, signedIn ? 'admin' : 'session')
      return signedIn
    })
    .finally(() => (asking = undefined))
  return asking
}

/** The answer, or null when it does not come in time. */
function answerInTime(answer: Promise<boolean | null>): Promise<boolean | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), SIGN_IN_ANSWER_MS)
    void answer.then((signedIn) => {
      clearTimeout(timer)
      resolve(signedIn)
    })
  })
}

/** Reads a chat's console output for sign-in links. The console is held back
 *  while agy is asked, so a real sign-in link never reaches the chat. */
export function watchSignInLinks(chat: {
  hold: (on: boolean) => void
  refuse: (trigger: 'output' | 'unverified') => void
}): (output: string) => void {
  let tail = ''
  let checking = false
  // Links that agy, signed in, had on its screen. It redraws them; a real
  // sign-in link is a new one every time.
  const harmless = new Set<string>()
  return (output) => {
    tail = (tail + output).slice(-8192)
    if (checking) return
    if (antigravitySignInLinks(tail).every((link) => [...harmless].some((known) => known.startsWith(link)))) return
    checking = true
    if (antigravityAccount(true).loggedIn === false) return chat.refuse('output')
    chat.hold(true)
    void answerInTime(confirmAntigravitySignIn()).then((signedIn) => {
      if (signedIn !== true) return chat.refuse(signedIn === null ? 'unverified' : 'output')
      for (const link of antigravitySignInLinks(tail)) harmless.add(link)
      checking = false
      chat.hold(false)
    })
  }
}
