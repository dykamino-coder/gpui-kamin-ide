// How an in-engine model switch reaches an engine's own records. The engine-
// neutral part lives in model-switch-record.ts; each engine's driver says, in
// a ModelSwitchRecording, where its marker goes and how it is undone.

import fs from 'node:fs'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineLabel } from '../conversation/engine-label'
import { syncNative, type ConversationContinuation, type NativeSession } from '../conversation/continuation'
import { nativeSerialized } from '../conversation/write-queue'
import type { ConversationSegment } from '../conversation/manifest'
import { buildSwitchEntry, type SwitchMarkerEntry } from '../conversation/switch-record'
import type { LogItem } from '../conversation/log-read'
import type { PtySession } from '../types/pty'

export interface SwitchContext {
  engine: AgentEngineId
  fromModel: string | null
  toModel: string
  continuation: ConversationContinuation | undefined
}

/** The marker of one switch in a multi-engine conversation, around its
 *  delivery to the active native session. */
export interface ConversationSwitchStep {
  /** Delivered: the native session now holds the marker. */
  delivered?(segment: ConversationSegment): void
  /** Rolled back after a delivery. */
  undo?(): void
}

export interface ModelSwitchRecording {
  /** A multi-engine conversation's active segment, before its marker is delivered. */
  conversation?(
    segment: ConversationSegment,
    op: 'sync' | 'syncOpen',
    marker: SwitchMarkerEntry,
  ): ConversationSwitchStep
  /** A single-engine chat whose model changed live (`/model`, `setModel`). */
  inPlace?(session: PtySession, nativeId: string, switched: SwitchContext): Promise<void>
  /** A single-engine chat whose CLI restarts with the new model, while the old
   *  one is stopped. Returns the rollback. */
  restart?(session: PtySession, nativeId: string, switched: SwitchContext): Promise<() => void>
}

export function fileSize(file: string | null): number {
  if (!file) return 0
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

export async function deliverSwitchNative(
  continuation: ConversationContinuation | undefined,
  target: NativeSession,
  item: LogItem,
  context: { conversationId: string; conversationDir?: string; log: string },
  op: 'sync' | 'syncOpen',
): Promise<boolean> {
  if (!continuation?.[op]) return false
  const outcome = await nativeSerialized(target, () => syncNative(continuation, target, [item], context, op))
  return outcome.kind === 'delivered'
}

export function makeSwitch(
  switched: Pick<SwitchContext, 'engine' | 'fromModel' | 'toModel'>,
  sessionId: string,
  parentUuid?: string | null,
): SwitchMarkerEntry {
  const { engine, fromModel, toModel } = switched
  return buildSwitchEntry({
    from: { engine, model: fromModel },
    to: { engine, model: toModel, label: engineLabel(engine, toModel) },
    sessionId,
    ...(parentUuid !== undefined ? { parentUuid } : {}),
  })
}
