// The Codex driver's continuation (conversation/continuation.ts): the
// app-server records history items into a thread without running a turn
// (`thread/inject_items`, codex rust-v0.170.0; the items persist in the
// thread's rollout and survive a resume). No model turn is spent.
//
// Turns of the other engines (conversation/portable-turns.ts) become Responses
// API items: user and assistant messages, and gateway tool calls as
// `function_call` / `function_call_output` under codex's MCP tool names.
//
// A thread joining the conversation is created holding it (seed). A thread
// the conversation returns to takes what it missed from the session that
// resumes it, before that session's first turn: loading a thread starts its
// MCP servers, and Bridge's endpoint lives only with a running session, so
// there is no background write. An app-server without the method answers with
// an error, which the caller turns into the block fallback.

import { codexRuntime } from '../codex/codex-runtime'
import type { CodexHost } from '../codex/codex-host'
import type { ConversationContinuation, ContinuationOutcome, SeedOutcome } from '../conversation/continuation'
import { contentText, portableTurns } from '../conversation/portable-turns'
import type { LogItem } from '../conversation/unified-log'
import { codexModel } from './session-codex'

export type CodexItem =
  | { type: 'message'; role: 'user' | 'assistant'; content: { type: 'input_text' | 'output_text'; text: string }[] }
  | { type: 'function_call'; name: string; arguments: string; call_id: string }
  | { type: 'function_call_output'; call_id: string; output: string }

function message(role: 'user' | 'assistant', text: string): CodexItem {
  return { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] }
}

/** The Responses API items of the log items, in order. */
export function codexItems(items: readonly LogItem[]): CodexItem[] {
  const out: CodexItem[] = []
  for (const { role, content } of portableTurns(items, 'codex')) {
    if (typeof content === 'string') {
      out.push(message(role, content))
      continue
    }
    let text: string[] = []
    const flush = () => {
      if (text.length) out.push(message(role, text.join('\n')))
      text = []
    }
    for (const b of content) {
      if (b.type === 'text') text.push(b.text)
      else if (b.type === 'tool_use') {
        flush()
        out.push({ type: 'function_call', name: b.name, arguments: JSON.stringify(b.input), call_id: b.id! })
      } else if (b.type === 'tool_result') {
        flush()
        out.push({ type: 'function_call_output', call_id: b.tool_use_id, output: contentText(b.content) })
      }
    }
    flush()
  }
  return out
}

/** Writes the items into a thread no session has open, then lets it go. */
async function injectDetached(host: CodexHost, threadId: string, items: CodexItem[]): Promise<void> {
  try {
    await host.rpc.request('thread/inject_items', { threadId, items })
  } finally {
    await host.rpc.request('thread/unsubscribe', { threadId }, { timeoutMs: 5_000 }).catch(() => undefined)
    host.forget(threadId)
  }
}

export const codexContinuation: ConversationContinuation = {
  // A thread loads with its MCP servers, and Bridge's endpoint exists only
  // for a running session: a resumed thread takes the delta once the joining
  // session has it open, before its first turn — not in the background.
  async syncOpen(target, items): Promise<ContinuationOutcome> {
    const host = await codexRuntime().host()
    if (!host.isAttached(target.nativeId))
      return { kind: 'fallback', reason: 'native_sync_failed', detail: 'the thread is not open in the session' }
    const injected = codexItems(items)
    if (injected.length) await host.rpc.request('thread/inject_items', { threadId: target.nativeId, items: injected })
    return { kind: 'delivered' }
  },
  async seed(target, items): Promise<SeedOutcome> {
    const injected = codexItems(items)
    if (injected.length === 0) return { kind: 'fallback', reason: 'native_seed_failed', detail: 'no turns to write' }
    const host = await codexRuntime().host()
    // A new thread has no MCP server yet; the session that resumes it sets
    // its instructions, tools and effort.
    const started = await host.rpc.request<{ thread: { id: string } }>('thread/start', {
      model: codexModel(target.model) ?? null,
      cwd: target.settingsDir,
      approvalPolicy: 'never',
      sandbox: 'read-only',
    })
    await injectDetached(host, started.thread.id, injected)
    return { kind: 'seeded', nativeId: started.thread.id }
  },
}
