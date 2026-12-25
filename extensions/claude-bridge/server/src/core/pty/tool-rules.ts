// Rules that are for certain files (`paths`), on an engine that has no rule
// files of its own: their text goes with the result of the tool call that
// touched such a file. The chat's instructions list these rules, so the model
// knows that the text is the person's and not the file's (synced-instructions.ts).
import { createHash } from 'node:crypto'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { engineOrLegacy, engineDescriptor } from '../engine/engines'
import { queueConfigurationNotice } from '../hooks/hook-notices'
import type { PtySession } from '../types/pty'
import { record } from './mcp-modern'
import { fileOfCall, ruleIsFor, syncedRules, type RuleFile } from './rule-files'
import { CLAUDE_TOOL_PREFIX } from './session-instructions'

/** What each model context of a session was given: context, then the rules' texts. */
const given = new WeakMap<PtySession, Map<string, Set<string>>>()

/** Part of the chat left its context (a return to an earlier prompt): the rules go again. */
export function forgetGivenRules(session: PtySession): void {
  given.delete(session)
}

export function getsRulesFromBridge(session: PtySession): session is PtySession & { bearerHash: string } {
  return capabilitiesOf(session.engine)?.ruleFiles === 'instructions' && !!session.bearerHash
}

/** The rules of a chat; one that cannot be read is named in the chat. */
export function chatRules(session: PtySession & { bearerHash: string }): RuleFile[] {
  return syncedRules(session.bearerHash, session.cwd, (source, error) =>
    queueConfigurationNotice(session, source, error),
  )
}

/** `result` with the rules for the file this call touched. `context` names the
 *  model context the call came from: each rule goes there once. Without it the
 *  rules go with every such call, never silently with none. */
export function withToolRules(
  session: PtySession,
  call: { name: string; input: unknown; context?: string },
  result: unknown,
): unknown {
  const file = fileOfCall(call.name, call.input)
  if (!file || !session.cwd || !getsRulesFromBridge(session)) return result
  const output = record(result)
  if (!output || output.isError === true || !Array.isArray(output.content)) return result
  const { cwd } = session
  let rules = chatRules(session).filter((rule) => rule.patterns.length && ruleIsFor(rule.patterns, cwd, file))
  if (call.context !== undefined) {
    const contexts = given.get(session) ?? new Map<string, Set<string>>()
    given.set(session, contexts)
    const known = contexts.get(call.context) ?? new Set<string>()
    contexts.set(call.context, known)
    const key = (rule: RuleFile) =>
      createHash('sha256')
        .update(JSON.stringify([rule.owner, rule.name, rule.text]))
        .digest('hex')
    rules = rules.filter((rule) => !known.has(key(rule)))
    for (const rule of rules) known.add(key(rule))
  }
  if (!rules.length) return result
  const text = rules
    .map((rule) => `# Rule for this file (${rule.owner}, rules/${rule.name})\n\n${rule.text}`)
    .join('\n\n')
    .replaceAll(CLAUDE_TOOL_PREFIX, engineDescriptor(engineOrLegacy(session.engine)).mcpToolPrefix)
  return { ...output, content: [...output.content, { type: 'text', text }] }
}
