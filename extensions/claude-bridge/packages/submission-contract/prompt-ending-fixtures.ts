// What Claude Code 2.1.354 stored for prompts that hooks ended, recorded on a
// test chat (INC-2026-0243): the hook's command line is shortened and the
// offsets counted again, identifiers and paths are replaced.
import type { QueueEntry } from './index.js'

export interface EndingRow extends QueueEntry {
  subtype: string
  level: string
  uuid: string
  timestamp: string
  content: string
  promptSubmitEnding: { ending: Record<string, unknown>; promptKept: boolean }
  promptHookNotice?: Record<string, unknown>
}

const COMMAND = '[node -e const input=JSON.parse(await read());relay(input)]: '

function ending(uuid: string, at: number, content: string, rest: Partial<EndingRow>): EndingRow {
  return {
    type: 'system',
    subtype: 'informational',
    level: 'warning',
    isMeta: false,
    isSidechain: false,
    uuid,
    timestamp: new Date(at).toISOString(),
    content,
    promptSubmitEnding: { ending: {}, promptKept: false },
    ...rest,
  } as EndingRow
}

/** Exit code 2, or `{"decision":"block"}` with `json`: the prompt is quoted and does not stay. */
export function blockedPrompt(prompt: string, uuid: string, at: number, json = false): EndingRow {
  const reason = 'Refused by the test hook'
  const head = 'UserPromptSubmit operation blocked by hook:\n'
  const said = json ? reason : `${COMMAND}${reason}\n`
  const before = `${head}${said}\n\nOriginal prompt: `
  const content = before + prompt
  return ending(uuid, at, content, {
    promptSubmitEnding: { ending: { kind: 'blocked_by_hook', reason }, promptKept: false },
    promptHookNotice: {
      kind: 'blocked',
      event: 'UserPromptSubmit',
      reasonAt: head.length,
      reasonEnd: head.length + said.length,
      promptAt: before.length,
      contentLength: content.length,
    },
  })
}

/** `{"continue":false}`: the prompt has a row of its own before this one, and stays. */
export function stoppedPrompt(uuid: string, at: number): EndingRow {
  const reason = 'Stopped by the test hook'
  const content = `Operation stopped by hook: ${reason}`
  return ending(uuid, at, content, {
    promptSubmitEnding: { ending: { kind: 'stopped_by_hook', reason }, promptKept: true },
    promptHookNotice: { kind: 'stopped', reasonAt: content.length - reason.length, contentLength: content.length },
  })
}

/** An end no hook command answered for: nothing is quoted. Written from the CLI's own rule, not recorded. */
export function unquotedEnding(uuid: string, at: number, end: Record<string, unknown>): EndingRow {
  return ending(uuid, at, 'The prompt was not sent to the model', {
    promptSubmitEnding: { ending: end, promptKept: false },
  })
}
