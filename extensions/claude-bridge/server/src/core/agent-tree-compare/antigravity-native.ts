// Antigravity's native journal: every conversation, a child too, writes
// `brain/<conversation>/.system_generated/logs/transcript_full.jsonl`, one step
// per line. A parent's `invoke_subagent` call (agy 1.5.30: `TypeName`, `Role`)
// is followed by an INVOKE_SUBAGENT step whose receipt names the child
// ("Created the following subagent:\n{conversationId}"); the child's
// PLANNER_RESPONSE steps carry its model, its tool calls and its answers.
// The transcript records no end state: agy reports it by hook only, so the
// state is a limitation of this journal.
import path from 'node:path'
import { readJsonl } from './claude-shape'
import type { ChildFacts } from './facts'

const transcript = (brain: string, id: string) =>
  path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl')

interface Step {
  type?: string
  model?: string
  content?: string
  tool_calls?: Array<{ name?: string; args?: { TypeName?: string; Role?: string } }>
}

function createdChild(content: string | undefined): string | undefined {
  const at = content?.indexOf('Created the following subagent:')
  if (at === undefined || at < 0) return undefined
  const body = content!.slice(at).match(/\{[\s\S]*\}/)?.[0]
  try {
    const id = (JSON.parse(body ?? '') as { conversationId?: unknown }).conversationId
    return typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

/** The children of conversation `root` at any depth, read from `brain`. */
export function antigravityNative(brain: string, root?: string): ChildFacts[] {
  if (!root) throw new Error('--root <conversation id> is required for antigravity')
  const out: ChildFacts[] = []
  const seen = new Set([root])
  const walk = (conversation: string, parent: string | null) => {
    let pendingType: string | undefined
    for (const step of readJsonl(transcript(brain, conversation)) as Step[]) {
      const invoke = step.tool_calls?.find((call) => call.name === 'invoke_subagent')
      if (invoke) pendingType = invoke.args?.TypeName ?? invoke.args?.Role
      if (step.type !== 'INVOKE_SUBAGENT') continue
      const child = createdChild(step.content)
      if (!child || seen.has(child) || out.length >= 256) continue
      seen.add(child)
      const steps = readJsonl(transcript(brain, child)) as Step[]
      const planned = steps.filter((s) => s.type === 'PLANNER_RESPONSE')
      const answers = planned.filter((s) => s.content && !s.tool_calls?.length)
      out.push({
        id: child,
        parent,
        type: pendingType,
        model: planned.find((s) => s.model)?.model,
        calls: planned.reduce((n, s) => n + (s.tool_calls?.length ?? 0), 0),
        result: answers.at(-1)?.content,
      })
      pendingType = undefined
      walk(child, child)
    }
  }
  walk(root, null)
  return out
}
