import { changeWithContext } from '../engine/context-block'

// The text that goes into Claude Code's composer. The CLI (2.1.354, live) drops invisible
// characters from what is pasted there and turns every kind of row break into `\n`; a paste with
// a direction mark it also holds back at the first Enter, and a control code can end the paste.
// The text gets that form once, before it is typed: then the composer, the prompt and the stored
// row hold what Bridge sent.

/** ANSI codes: whole, or their visible rest would stay. */
const CODES = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|\x1b[@-Z\\^_]/g
const BREAKS = /\r\n?|[\v\f\x85\u2028\u2029]/g
/** Not the joiners and the variation selectors: whether the CLI keeps one depends on the letters or
 * the emoji around it, and prompts are compared without them. */
const HIDDEN =
  /\u034f|\u17b4|\u17b5|[\u180b-\u180f]|[\x00-\x08\x0e-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e00ff}]/gu

/** Bridge's hidden context gets the same form, and is signed in it. The CLI also escapes the tags of
 * a paste that stand in a paste: earlier messages can quote one. */
export const typedText = (text: string): string =>
  changeWithContext(text, (part, hidden) =>
    hidden ? kept(part).replace(/<(\/?pasted_content)/g, '<\\$1') : kept(part),
  )

function kept(text: string): string {
  return text
    .replace(CODES, '')
    .replace(BREAKS, '\n')
    .replace(/\t/g, '    ')
    .replace(HIDDEN, '')
    .replace(/\p{Cs}/gu, '\ufffd')
    .normalize('NFC')
}
