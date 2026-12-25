// How much of a conversation the Claude driver writes into a Claude session at
// once, by the count the Claude CLI applies itself (continuation.ts
// DeliveryBudget): Claude's window and estimate, not the core's.

import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { DeliveryBudget } from '../conversation/continuation'

/** Tokens of content by the estimate the Claude CLI applies to messages it
 *  has no usage for (claude-code 2.1.177, the transcript token count): text
 *  length / 4, a fixed 2000 per image or document. */
export function estimateTokens(content: string | readonly ContentBlock[] | undefined): number {
  return estimate(content, (text) => text.length)
}

function estimate(content: string | readonly ContentBlock[] | undefined, size: (text: string) => number): number {
  if (!content) return 0
  if (typeof content === 'string') return Math.round(size(content) / 4)
  let n = 0
  for (const b of content) {
    // Images and documents are blocks the shared type does not name.
    const kind: string = b.type
    if (b.type === 'text') n += Math.round(size(b.text) / 4)
    else if (kind === 'image' || kind === 'document') n += 2000
    else if (b.type === 'tool_result') n += estimate(b.content, size)
    else if (b.type === 'tool_use') n += Math.round(size(b.name + JSON.stringify(b.input ?? {})) / 4)
    else if (b.type === 'thinking') n += Math.round(size(b.thinking ?? '') / 4)
    else n += Math.round(size(JSON.stringify(b)) / 4)
  }
  return n
}

/** One delivery into a Claude session holds at most half of the 200k-token
 *  window Claude models have by default, so the CLI keeps room for its own
 *  instructions, tools and a compaction. Counted in bytes: the CLI's own
 *  estimate takes four letters for a token in every language, and a text in
 *  Cyrillic is about twice as long as it says. */
export const CLAUDE_DELIVERY_BUDGET: DeliveryBudget = {
  tokens: 100_000,
  estimate: (content) => estimate(content, Buffer.byteLength),
}
