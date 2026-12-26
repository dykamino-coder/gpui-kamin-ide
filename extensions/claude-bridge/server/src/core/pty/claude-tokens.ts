// How much of a conversation the Claude driver writes into a Claude session at
// once, by the count the Claude CLI applies itself (continuation.ts
// DeliveryBudget): Claude's window and estimate, not the core's.

import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { DeliveryBudget } from '../conversation/continuation'

/** Tokens of content by the estimate the Claude CLI applies to messages it
 *  has no usage for (claude-code 2.1.177, the transcript token count): text
 *  length / 4, a fixed 2000 per image or document. */
export function estimateTokens(content: string | readonly ContentBlock[] | undefined): number {
  return estimate(content, (text) => text.length / 4)
}

function estimate(content: string | readonly ContentBlock[] | undefined, tokens: (text: string) => number): number {
  if (!content) return 0
  if (typeof content === 'string') return Math.round(tokens(content))
  let n = 0
  for (const b of content) {
    // Images and documents are blocks the shared type does not name.
    const kind: string = b.type
    if (b.type === 'text') n += Math.round(tokens(b.text))
    else if (kind === 'image' || kind === 'document') n += 2000
    else if (b.type === 'tool_result') n += estimate(b.content, tokens)
    else if (b.type === 'tool_use') n += Math.round(tokens(b.name + JSON.stringify(b.input ?? {})))
    else if (b.type === 'thinking') n += Math.round(tokens(b.thinking ?? ''))
    else n += Math.round(tokens(JSON.stringify(b)))
  }
  return n
}

/** UTF-8 bytes of a conversation that make a token for Claude. Measured on Opus
 *  5.6 with a million bytes of Russian text, code and tool results: 2.4. The
 *  CLI's own four letters came to little more than half of the real count. */
const BYTES_PER_TOKEN = 2.4

/** One delivery into a Claude session holds at most half of the 200k-token
 *  window Claude models have by default, so the CLI keeps room for its own
 *  instructions, tools and a compaction. */
export const CLAUDE_DELIVERY_BUDGET: DeliveryBudget = {
  tokens: 100_000,
  estimate: (content) => estimate(content, (text) => Buffer.byteLength(text) / BYTES_PER_TOKEN),
}
