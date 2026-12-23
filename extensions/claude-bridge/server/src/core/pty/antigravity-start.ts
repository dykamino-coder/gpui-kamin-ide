// What a chat is told when agy does not get through its start, and the
// launch-phase contract of its first prompt (launch-phase.ts). Only a type
// comes from there: the driver object reads this module while the driver
// registry is still loading, so it must not depend on that registry.
import type { FirstPromptContract } from './launch-phase'

/** What a chat is told when agy, with a token, never got past authenticating. */
export const ANTIGRAVITY_START_UNFINISHED =
  'Antigravity did not finish starting (it stayed authenticating). Try again in a moment; ' +
  'if it repeats, ask an administrator to check the Antigravity sign-in on this Bridge server.'

/** What a chat is told when agy showed a sign-in link and could not check the
 *  account, as without a connection to Google. The account's state stays. */
export const ANTIGRAVITY_SIGN_IN_UNVERIFIED =
  'Antigravity could not check its sign-in with Google, so this chat was stopped. Try again in a moment; ' +
  'if it repeats, ask an administrator to check the connection of this Bridge server to Google.'

/** What the sender of a held message is told when agy never showed its prompt
 *  and asked nothing Bridge could read: its setup on the server is unfinished. */
export const ANTIGRAVITY_SETUP_UNFINISHED =
  'Not sent: Antigravity has not shown its prompt since this chat started, so its setup on this Bridge server ' +
  'is not finished. Your message is back in the input. Try again in a moment; if it repeats, ask an ' +
  'administrator to finish the Antigravity CLI setup in the server console.'

/** agy answers its first prompt within seconds; twice its own start limit
 *  covers a loaded server before a held message is given back. */
export const antigravityFirstPrompt: FirstPromptContract = { limitMs: 30_000, unfinished: ANTIGRAVITY_SETUP_UNFINISHED }
