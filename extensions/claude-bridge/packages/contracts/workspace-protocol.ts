import type { WireRefusal } from './wire-versions.js'
// The browser carries existing BridgeHost frames; no alternate tool protocol.
/** Internal catch-up projection. Omit it to restore every tab after reconnect. */
export type DeliveryScope = { shown: string } | { receipts: string }

/** What a browser page sends its workspace host outside the page API: the arguments of each channel. */
export interface WorkspacePageSends {
  /** A host effect (a download, a confirmation) ended: its value, or why it failed. */
  'workspace:effect-result': [id: string, value: unknown, error?: string]
  /** The effect waits for the person (true) or not. */
  'workspace:effect-state': [id: string, waiting: boolean]
  'workspace:terminal-sync': [tabId: string]
  'workspace:sync': []
  'workspace:file-panel': [state: import('./file-panel-state.js').FilePanelState]
}

export interface InvokeFrame {
  kind: 'invoke'
  id: number
  generation: string
  channel: string
  args: unknown[]
}

/** How an invoke ended: its result, or why it failed (`errorCode` for a
 *  failure the page acts on, such as INVOKE_CAPACITY). */
export type InvokeOutcome =
  | { ok: true; result?: unknown }
  | { ok: false; error: string; errorCode?: string }

/** The invoke a reply answers. A host that refuses a malformed invoke still answers with what it named. */
export interface InvokeRef { readonly id?: number; readonly generation?: string }

/** The answer to one invoke: it carries that invoke's id and document generation. */
export type InvokeReplyFrame = { kind: 'invoke-reply'; id?: number; generation?: string } & InvokeOutcome

/** The one way to answer an invoke: the reply names the invoke it answers. */
export function invokeReply(invoke: InvokeRef, outcome: InvokeOutcome): InvokeReplyFrame {
  return { kind: 'invoke-reply', id: invoke.id, generation: invoke.generation, ...outcome }
}
/** A successful answer. */
export function invokeResult(invoke: InvokeRef, result: unknown): InvokeReplyFrame {
  return invokeReply(invoke, { ok: true, result })
}
/** A failed answer: `error` is the text the page shows; `fallback` when it is not an Error. */
export function invokeFailure(invoke: InvokeRef, error: unknown, fallback: string, errorCode?: string): InvokeReplyFrame {
  const text = error instanceof Error ? error.message : typeof error === 'string' && error ? error : fallback
  return invokeReply(invoke, { ok: false, error: text, ...(errorCode ? { errorCode } : {}) })
}

/** The host's answer to the workspace wire of a page's first command (page event \workspace:wire\). */
export function wireAnswerFrame(version: number): { kind: 'event'; channel: 'workspace:wire'; args: [number] } {
  return { kind: 'event', channel: 'workspace:wire', args: [version] }
}
/** The host cannot read the page's workspace wire (page event \workspace:wire-refused\); it closes the socket next. */
export function wireRefusedFrame(refusal: WireRefusal): { kind: 'event'; channel: 'workspace:wire-refused'; args: [WireRefusal] } {
  return { kind: 'event', channel: 'workspace:wire-refused', args: [refusal] }
}

export interface SendFrame {
  kind: 'send'
  channel: string
  args: unknown[]
  /** Browser's opaque host logical file view; never authentication. */
  fileViewId?: string
}

export interface DiagnosticFrame {
  kind: 'invoke-diagnostic'
  id: number
  generation: string
  channel: string
  stage: string
}

export interface ReleaseFrame {
  kind: 'invoke-release'
  id: number
  generation: string
}

/** Internal environment-to-host control; not accepted from the socket parser. */
export interface HumanWaitFrame {
  kind: 'invoke-human-wait'
  id: number
  generation: string
  waiting: boolean
}
export type ClientFrame = InvokeFrame | SendFrame | DiagnosticFrame | ReleaseFrame | HumanWaitFrame
export type HostFrame = Record<string, unknown>

export function parseClientFrame(raw: string): ClientFrame {
  const frame: unknown = JSON.parse(raw)
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error('Invalid frame')
  const f = frame as Record<string, unknown>
  if (f.kind === 'invoke-release') {
    if (!Number.isSafeInteger(f.id) || (f.id as number) < 1 ||
      typeof f.generation !== 'string' || !f.generation || f.generation.length > 128) throw new Error('Invalid request identity')
    return f as unknown as ReleaseFrame
  }
  if (f.kind === 'invoke-diagnostic') {
    if (!['renderer-sent', 'renderer-received', 'renderer-duplicate', 'renderer-unknown',
      'renderer-other-document', 'renderer-ended', 'renderer-send-threw'].includes(String(f.stage)) ||
      !Number.isSafeInteger(f.id) || (f.id as number) < 0 ||
      typeof f.channel !== 'string' || f.channel.length > 256 ||
      typeof f.generation !== 'string' || f.generation.length > 256) throw new Error('Invalid diagnostic')
    return f as unknown as DiagnosticFrame
  }
  if (f.kind !== 'invoke' && f.kind !== 'send') throw new Error('Invalid frame kind')
  if (typeof f.channel !== 'string' || !f.channel || f.channel.length > 256) throw new Error('Invalid channel')
  if (!Array.isArray(f.args) || f.args.length > 32) throw new Error('Invalid arguments')
  if (f.kind === 'invoke' && (
    !Number.isSafeInteger(f.id) || (f.id as number) < 1 ||
    typeof f.generation !== 'string' || !f.generation || f.generation.length > 128
  )) throw new Error('Invalid request identity')
  return f as unknown as ClientFrame
}
