// Native images stay within the current conversation. Project tools go
// through the Bridge gateway, where the client decides each mcp:call.
import path from 'node:path'
import { isNativeMediaRead } from './native-media-read'
import { bridgeToolName, toolArgs } from './antigravity-steps'
import { sessionToolAccess } from './mcp-session-catalog'
import { ownGatewaySchemaRead } from './antigravity-schema-files'
import { ownsToolOverflow } from './antigravity-overflow'
import type { PtySession } from '../types/pty'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export type GateDecision = { decision: 'auto_approve' | 'deny'; reason: string; planRefused?: true }

/** Only the parent and its journal-confirmed generator may use native images. */
export function nativeImageTool(call: Record<string, unknown>, root: string, plan: boolean): GateDecision | undefined {
  if (call.name === 'read_file' && isNativeMediaRead(toolArgs(call.args).Path, root))
    return { decision: 'auto_approve', reason: 'Read native conversation image artifact' }
  if (plan) return
  if (!isRecord(call.args)) return
  const args = call.args as Record<string, unknown>
  if (
    call.name === 'invoke_subagent' &&
    args.TypeName === 'image-generator' &&
    typeof args.Prompt === 'string' &&
    args.Prompt.trim() &&
    typeof args.Role === 'string' &&
    Object.keys(args).every((key) => ['TypeName', 'Prompt', 'Role'].includes(key))
  )
    return { decision: 'auto_approve', reason: 'Native image generator' }
  if (call.name !== 'generate_image') return
  if (Object.keys(args).some((key) => !['Prompt', 'ImageName', 'ImagePaths', 'AspectRatio'].includes(key))) return
  if ('AspectRatio' in args && (typeof args.AspectRatio !== 'string' || !/^[1-9]\d?:[1-9]\d?$/.test(args.AspectRatio)))
    return
  const { Prompt, ImageName, ImagePaths = [] } = args
  if (typeof Prompt !== 'string' || !Prompt.trim()) return
  if (typeof ImageName !== 'string' || !/^[\p{L}\p{N}_-]{1,100}$/u.test(ImageName)) return
  if (
    !Array.isArray(ImagePaths) ||
    ImagePaths.length > 16 ||
    !ImagePaths.every((file) => isNativeMediaRead(file, root))
  )
    return
  return { decision: 'auto_approve', reason: 'Generate a native conversation image' }
}

export function generatorTool(
  call: Record<string, unknown>,
  root: string,
  parent: string,
  plan: boolean,
): GateDecision | undefined {
  if (plan) return
  if (call.name === 'generate_image') return nativeImageTool(call, root, false)
  return parentReply(call, parent)
}

export function parentReply(call: Record<string, unknown>, parent: string): GateDecision | undefined {
  if (call.name !== 'send_message' || !call.args || typeof call.args !== 'object') return
  const args = call.args as Record<string, unknown>
  if (args.Recipient === parent && typeof args.Message === 'string' && Object.keys(args).length === 2)
    return { decision: 'auto_approve', reason: 'Return result to parent conversation' }
}

export function imageHook(
  call: Record<string, unknown>,
  appDir: string,
  conversation: {
    nativeId: string
    transcript: { ownsGenerator(id: unknown): boolean; ownsGeneratedImage(file: unknown): boolean; drain?(): void }
  },
  id: unknown,
  accepted: boolean,
  session: PtySession,
) {
  const parent = conversation.nativeId
  const owner = accepted && id === parent
  if (!owner && (accepted || !conversation.transcript.ownsGenerator(id))) return
  if (owner && call.name === 'read_file') {
    const read = overflowRead(toolArgs(call.args).Path, appDir, parent, conversation.transcript)
    if (read) return read
  }
  const mode = session.launchConfig?.permissionMode
  if (owner && mode !== 'plan' && call.name === 'read_file') {
    const args = toolArgs(call.args)
    if (Object.keys(args).length === 1 && conversation.transcript.ownsGeneratedImage(args.Path))
      return { decision: 'auto_approve', reason: 'Read the image already delivered in this turn' }
  }
  const root = path.join(appDir, 'brain', parent, '.system_generated', 'steps')
  return owner ? nativeImageTool(call, root, mode === 'plan') : generatorTool(call, root, parent, mode === 'plan')
}

/** Reading the file agy saved this chat's large tool result to (antigravity-overflow.ts):
 *  a read in any mode, as the result itself was. The step that named it may
 *  still be unprojected, so the journal is read up to now before refusing. */
function overflowRead(file: unknown, appDir: string, id: string, transcript: { drain?(): void }) {
  const root = path.join(appDir, 'brain', id)
  if (!ownsToolOverflow(id, root, file)) {
    transcript.drain?.()
    if (!ownsToolOverflow(id, root, file)) return undefined
  }
  return { decision: 'auto_approve' as const, reason: 'Read the saved output of a tool result in this chat' }
}

const ONLY_GATEWAY = 'Only Bridge MCP gateway tools are permitted'

/** `schemaRoot` is agy's `<appDir>/mcp/<server>`, where it writes the schemas of
 *  on-demand tools; agy 1.5.24 `read_file` takes the file as `Path`. Only this
 *  chat's own tools' schemas are readable (antigravity-schema-files.ts). */
export function bridgeToolGate(
  session: PtySession,
  call: unknown,
  server: string,
  schemaRoot: string,
  planRefusal: string,
): GateDecision {
  const named = call && typeof call === 'object' ? (call as { name?: unknown; args?: unknown }) : undefined
  if (named?.name === 'read_file' && ownGatewaySchemaRead(session, toolArgs(named.args).Path, schemaRoot))
    return { decision: 'auto_approve', reason: 'Read Bridge gateway tool schema' }
  // The launcher already handled permitted image generation and configured agents.
  if (named?.name === 'invoke_subagent')
    return {
      decision: 'deny',
      reason: 'Use the exact TypeName of a configured subagent. If none fits, report that delegation is unavailable.',
    }
  const tool = bridgeToolName(call, server)
  const access = tool === undefined ? undefined : sessionToolAccess(session, tool)
  if (!access) return { decision: 'deny', reason: ONLY_GATEWAY }
  // The chat's mode is enforced here: agy has no other tools to restrict.
  if (session.launchConfig?.permissionMode === 'plan' && access !== 'read')
    return { decision: 'deny', reason: planRefusal, planRefused: true }
  return { decision: 'auto_approve', reason: 'Bridge client permission gateway' }
}
