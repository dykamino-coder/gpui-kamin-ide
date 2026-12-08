// The Codex driver's continuation (conversation/continuation.ts): the
// app-server records history items into a thread without running a turn
// (`thread/inject_items`, codex rust-v0.170.0; the items persist in the
// thread's rollout and survive a resume). No model turn is spent.
//
// Turns of the other engines (conversation/portable-turns.ts) become Responses
// API items as codex itself records them: user and assistant messages, and
// gateway tool calls as `function_call` under codex's MCP namespace and the
// tool's own name (codex-mcp tools.rs: namespace `mcp__<server>`), with their
// full results as `function_call_output` — images included, as input images
// (protocol models.rs FunctionCallOutputContentItem).
//
// An inactive thread is resumed in the shared app-server with MCP disabled
// for background injection. Its writer is reserved until unsubscribe; an
// active session instead injects through its own owner before the first turn.
// New threads are started by the joining session with its own launch context.
// Injected items persist in the rollout but are not emitted as ordinary
// thread items (only experimental raw events), so the native pump does not
// copy the imported conversation back into the unified log.
// An app-server without the method answers with an error, which the caller
// turns into the block fallback.

import { nativeMedia } from '../conversation/media'
import { createHash } from 'node:crypto'
import type { ContentBlock } from '../../shared/jsonl-types'
import type { CodexHost } from '../codex/codex-host'
import { JsonRpcError, JsonRpcTimeoutError, METHOD_NOT_FOUND } from '../codex/jsonrpc'
import { codexRuntime } from '../codex/codex-runtime'
import type {
  ContinuationContext,
  ContinuationOutcome,
  ConversationContinuation,
  DeliveryBudget,
} from '../conversation/continuation'
import { contentText, portableTurns } from '../conversation/portable-turns'
import type { LogItem } from '../conversation/unified-log'
import { codexReceipts } from './codex-receipts'
import { engineDescriptor } from '../engine/engines'

type Text = { type: 'input_text' | 'output_text'; text: string }
type Image = { type: 'input_image'; image_url: string }
type OutputPart = { type: 'input_text'; text: string } | Image

export type CodexItem = { id?: string } & (
  | { type: 'message'; role: 'user' | 'assistant'; content: Array<Text | Image> }
  | { type: 'function_call'; namespace?: string; name: string; arguments: string; call_id: string }
  | { type: 'function_call_output'; call_id: string; output: string | OutputPart[] }
)

/** Codex's name of a tool call: a gateway tool under its MCP namespace. */
function callName(name: string): { namespace?: string; name: string } {
  const prefix = engineDescriptor('codex').mcpToolPrefix
  if (name.startsWith(prefix) && name.length > prefix.length)
    return { namespace: prefix.replace(/_+$/, ''), name: name.slice(prefix.length) }
  return { name }
}

/** An image block as codex takes it: inline bytes as a data URL. The
 *  app-server refuses a whole call that holds a remote (http/https) image URL
 *  (codex rust-v0.170.0 app-server image_url.rs, turn_processor.rs), so such
 *  an image — or one without a source — is told as text instead. */
function codexImage(block: ContentBlock): { url: string } | { text: string } {
  const source = (block as { source?: { type?: string; url?: string; media_type?: string; data?: string } }).source
  if (source?.type === 'base64' && source.data)
    return { url: `data:${source.media_type ?? 'image/png'};base64,${source.data}` }
  if (source?.type === 'url' && source.url?.startsWith('data:')) return { url: source.url }
  return { text: source?.type === 'url' && source.url ? `[image: ${source.url}]` : '[image]' }
}

function resultOutput(content: string | ContentBlock[]): string | OutputPart[] {
  if (typeof content === 'string') return content
  if (!content.some((b) => (b.type as string) === 'image')) return contentText(content)
  return content.flatMap((b): OutputPart[] => {
    if ((b.type as string) === 'image') {
      const image = codexImage(b)
      return ['url' in image ? { type: 'input_image', image_url: image.url } : { type: 'input_text', text: image.text }]
    }
    const text = contentText([b])
    return text ? [{ type: 'input_text', text }] : []
  })
}

/** The Responses API items of the log items, in order. */
export function codexItems(items: readonly LogItem[], earlier?: string, identified = false): CodexItem[] {
  const out: CodexItem[] = []
  for (const { key, role, content } of portableTurns(items, 'codex', earlier ? { earlier } : {})) {
    let index = 0
    const add = (item: CodexItem) =>
      out.push(
        identified
          ? {
              ...item,
              id: `bridge-${createHash('sha256').update(`${key}:${index++}`).digest('hex')}`,
            }
          : item,
      )
    const kind = role === 'user' ? 'input_text' : 'output_text'
    if (typeof content === 'string') {
      add({ type: 'message', role, content: [{ type: kind, text: content }] })
      continue
    }
    let parts: Array<Text | Image> = []
    const flush = () => {
      if (parts.length) add({ type: 'message', role, content: parts })
      parts = []
    }
    for (const b of content) {
      if (b.type === 'text') parts.push({ type: kind, text: b.text })
      else if ((b.type as string) === 'image') {
        const image = codexImage(b)
        // Codex takes images as user input; keep the assistant's attachment
        // in that native carrier, with its provenance.
        if ('url' in image && role === 'user') parts.push({ type: 'input_image', image_url: image.url })
        else if ('url' in image) {
          flush()
          add({
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: 'Attachment from the preceding assistant response.' },
              { type: 'input_image', image_url: image.url },
            ],
          })
        } else parts.push({ type: kind, text: 'text' in image ? image.text : '[image]' })
      } else if (b.type === 'tool_use') {
        flush()
        add({ type: 'function_call', ...callName(b.name), arguments: JSON.stringify(b.input), call_id: b.id! })
      } else if (b.type === 'tool_result') {
        flush()
        let output = resultOutput(b.content)
        // Codex models.rs serializes FunctionCallOutputPayload.body only;
        // its internal success field cannot survive a rollout/readback.
        if (b.is_error)
          output =
            typeof output === 'string'
              ? `[tool result error]\n${output}`
              : [{ type: 'input_text', text: '[tool result error]' }, ...output]
        add({ type: 'function_call_output', call_id: b.tool_use_id, output })
      }
    }
    flush()
  }
  return out
}

// Codex's own estimate of content it has no usage for (rust-v0.170.0):
// UTF-8 bytes / 4, rounded up (utils/string truncate.rs approx_token_count),
// an image 7373 bytes (core context_manager/history.rs
// RESIZED_IMAGE_BYTES_ESTIMATE).
const CODEX_BYTES_PER_TOKEN = 4
const CODEX_IMAGE_BYTES = 7373

function codexBytes(content: string | readonly ContentBlock[] | undefined): number {
  if (!content) return 0
  if (typeof content === 'string') return Buffer.byteLength(content)
  let n = 0
  for (const b of content) {
    if ((b.type as string) === 'image') n += CODEX_IMAGE_BYTES
    else if (b.type === 'text') n += Buffer.byteLength(b.text)
    else if (b.type === 'tool_result') n += codexBytes(b.content)
    else if (b.type === 'tool_use') n += Buffer.byteLength(b.name + JSON.stringify(b.input ?? {}))
    else if (b.type === 'thinking') n += Buffer.byteLength(b.thinking ?? '')
    else n += Buffer.byteLength(JSON.stringify(b))
  }
  return n
}

/** One delivery into a codex thread: at most 100k tokens by codex's own
 *  estimate. The thread's window comes from the model catalog at run time
 *  (model/list `context_window`); this share leaves the thread room for its
 *  own instructions, tools and a compaction. */
export const CODEX_DELIVERY_BUDGET: DeliveryBudget = {
  tokens: 100_000,
  estimate: (content) => Math.ceil(codexBytes(content) / CODEX_BYTES_PER_TOKEN),
}

/** The rollout is the receipt, written and flushed by inject_items before
 * its response (codex_thread.rs). A Bridge crash before saving its cursor
 * must not duplicate accepted items. IDs are native ResponseItem IDs, not
 * an in-memory RPC cache. A fresh thread advertises its path before the
 * first injection creates the rollout; it has no durable receipts yet. */
async function inject(
  host: CodexHost,
  nativeId: string,
  items: readonly LogItem[],
  context: ContinuationContext,
): Promise<ContinuationOutcome> {
  const injected = codexItems(
    await nativeMedia(items, context.log, context.conversationDir, context.readAttachment),
    context.earlier,
    true,
  )
  if (!injected.length) return { kind: 'delivered' }
  const read = await host.rpc.request<{ thread: { path: string | null } }>('thread/read', {
    threadId: nativeId,
    includeTurns: false,
  })
  const receipts = read.thread.path ? await codexReceipts.read(read.thread.path) : new Set<string>()
  const missing = injected.filter((item) => !receipts.has(item.id!))
  try {
    if (missing.length) await host.rpc.request('thread/inject_items', { threadId: nativeId, items: missing })
  } catch (err) {
    // Older app-servers lack this capability. A refused or failed write on a
    // capable server is different: it must keep the current engine running.
    if (err instanceof JsonRpcError && err.code === METHOD_NOT_FOUND)
      return { kind: 'fallback', reason: 'no_native_sync' }
    if (err instanceof JsonRpcTimeoutError) {
      // The rollout may have flushed before the 30s RPC response timed out.
      // Re-check durable receipts so we never fail or duplicate an accepted write.
      const after = await host.rpc
        .request<{ thread: { path: string | null } }>('thread/read', { threadId: nativeId, includeTurns: false })
        .catch(() => null)
      const rolloutPath = after?.thread.path ?? read.thread.path
      if (rolloutPath) {
        const confirmed = await codexReceipts.read(rolloutPath).catch(() => null)
        if (confirmed && injected.every((item) => confirmed.has(item.id!))) return { kind: 'delivered' }
      }
    }
    throw err
  }
  return { kind: 'delivered' }
}

export const codexContinuation: ConversationContinuation = {
  budget: CODEX_DELIVERY_BUDGET,
  async sync(target, items, context) {
    const host = await codexRuntime().host()
    if (host.owner(target.nativeId))
      return { kind: 'fallback', reason: 'native_sync_failed', detail: 'the thread still has a live writer' }
    // Reserve before the first await: a foreground session cannot join this
    // thread while its background delivery is in progress. The conversation's
    // native-session queue serializes this with switching.
    // This reservation runs no model turn and owns no visible event stream.
    // Delivery is acknowledged by inject_items and durable rollout receipts.
    const detach = host.attach(target.nativeId, { onNotification() {}, onGap() {}, onExit() {} })
    try {
      await host.rpc.request('thread/resume', {
        threadId: target.nativeId,
        model: target.model,
        cwd: target.settingsDir,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        excludeTurns: true,
        config: {
          mcp_servers: {
            // Codex validates the transport before checking enabled. Keep a
            // valid, credential-free transport even for these disabled entries.
            bridge: { url: 'http://127.0.0.1:1/mcp', enabled: false, required: false },
            bridge_interactive: { url: 'http://127.0.0.1:1/mcp', enabled: false, required: false },
          },
        },
      })
      return await inject(host, target.nativeId, items, context)
    } finally {
      try {
        await host.rpc.request('thread/unsubscribe', { threadId: target.nativeId })
      } finally {
        detach()
      }
    }
  },
  async syncOpen(target, items, context: ContinuationContext): Promise<ContinuationOutcome> {
    // The thread's own app-server: after a sign-in change in the Codex terminal
    // it is the replaced one, which the current app-server is not (it has not
    // loaded the thread).
    const owner = (await codexRuntime().host()).owner(target.nativeId)
    if (!owner)
      return { kind: 'fallback', reason: 'native_sync_failed', detail: 'the thread is not open in the session' }
    return inject(owner, target.nativeId, items, context)
  },
}
