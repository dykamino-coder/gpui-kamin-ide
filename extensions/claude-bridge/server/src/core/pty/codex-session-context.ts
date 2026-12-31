// What a ChatGPT thread is told about its chat: the standing instructions, the
// model and the effort it runs on.
import { createHash } from 'node:crypto'
import type { CodexAgentSession } from '../codex/codex-session'
import { pendingStart } from '../hooks/bridge-lifecycle'
import type { TurnContext } from '../codex/turn-sender'
import type { CodexRuntime } from '../codex/codex-runtime'
import type { CodexModels } from '../codex/models'
import { SESSION_CONTEXT_OPEN } from '../codex/normalize'
import type { PtySession } from '../types/pty'
import { loadCodexChoice, patchCodexChoice } from './codex-choice'
import { codexEffort } from './codex-effort'
import { developerInstructions } from './codex-instructions'
/** Claude model ids from the shared selector never reach codex. */
export function codexModel(model: string | null | undefined): string | undefined {
  return model && !/^claude/i.test(model) ? model : undefined
}

const contextHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32)

/** The line that tells the model its exact id and effort: codex models know
 *  their family, not the identifier the chat runs ("Codex based on GPT-6"). */
export function modelLine(model: string | null | undefined, effort: string | null | undefined): string {
  if (!model) return ''
  return [
    '## Model',
    `This chat runs on the model \`${model}\`${effort ? ` with reasoning effort \`${effort}\`` : ''}.`,
    effort
      ? 'These are the settings Bridge requested at this point in the conversation. A later Bridge model line updates them for subsequent turns.'
      : 'When asked which model you are, answer with this exact identifier.',
  ].join('\n')
}

/** The effort a turn of `model` runs with: the one chosen in the chat, else
 *  the model's own default from the codex catalog. A chat that never picked
 *  one still runs on a definite level, and the model line must name it. */
export function effectiveEffort(
  model: string | null | undefined,
  effort: string | null | undefined,
  models: Pick<CodexModels, 'known'>,
): string | undefined {
  const entry = models.known(model)
  return (
    codexEffort(effort, entry?.reasoningEfforts) ?? codexEffort(entry?.defaultReasoningEffort, entry?.reasoningEfforts)
  )
}

/** The context record of what a thread was given at thread/start. */
export function startedContext(instructions: string, line: string): { prompt: string; model: string } {
  return { prompt: contextHash(instructions), model: contextHash(line) }
}

/**
 * What the thread's next turn must carry so the model works with the chat's
 * current instructions, model and effort; null when its context has them.
 *
 * codex puts developerInstructions into the model context only with a
 * thread's initial context: thread/resume of a thread that already ran a turn
 * stores them in its config and the model never sees them, so a prompt saved
 * after the first turn, or the model line after a switch, would not arrive.
 * The changed part is sent once in front of the next message: the whole
 * instructions when they changed, else the model line alone.
 */
export function sessionContextFor(
  seen: { prompt: string; model: string } | undefined,
  instructions: string,
  line: string,
): { text: string; record: { prompt: string; model: string } } | null {
  const record = startedContext(instructions, line)
  const promptChanged = seen?.prompt !== record.prompt
  if (!promptChanged && seen?.model === record.model) return null
  const parts = (promptChanged ? [instructions, line] : [line]).filter(Boolean)
  if (!parts.length) return null
  const text = [
    SESSION_CONTEXT_OPEN,
    'Bridge session context: it replaces the earlier session instructions and model line of this chat.',
    '',
    parts.join('\n\n'),
    '</bridge_session_context>',
  ].join('\n')
  return { text, record }
}

/** The session context the thread has not seen yet, recorded once codex took it.
 *  `started`: the instructions of a chat that keeps no launch configuration. */
export function nextTurnContext(
  session: PtySession,
  agent: CodexAgentSession,
  runtime: CodexRuntime,
  started: string | undefined,
): TurnContext | null {
  // Recomputed live, so Base Prompt or CLAUDE.md/AGENTS.md edits reach the very next turn.
  const instructions = session.launchConfig ? developerInstructions(session.launchConfig) : started
  const threadId = agent.conversationId()
  if (instructions === undefined || !threadId) return null
  const { settingsDir } = session
  const model = agent.model
  const next = sessionContextFor(
    loadCodexChoice(settingsDir, threadId)?.context,
    instructions,
    // The effort this turn/start names, so the line never says another one.
    modelLine(model, agent.reasoningEffort ?? effectiveEffort(model, session.effort, runtime.models)),
  )
  if (!next) return null
  return {
    text: next.text,
    delivered: () => patchCodexChoice(settingsDir, threadId, { context: next.record }),
  }
}

/** Only an accepted turn consumes the start rules and the settings together. */
export async function modelTurnContext(...args: Parameters<typeof nextTurnContext>): Promise<TurnContext | null> {
  const start = await pendingStart(args[0])
  if (args[0].teardown) throw new Error('Session ended while waiting for start rules')
  const settings = nextTurnContext(...args)
  if (!start) return settings
  return {
    text: [settings?.text, SESSION_CONTEXT_OPEN, ...start.context, '</bridge_session_context>']
      .filter(Boolean)
      .join('\n\n'),
    delivered() {
      start.delivered()
      settings?.delivered()
    },
  }
}
