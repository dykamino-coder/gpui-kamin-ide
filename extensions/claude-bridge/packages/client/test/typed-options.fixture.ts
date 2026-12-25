// Compiled (not run) with the public entry by public-entry.test.ts: what a
// program writes against the typed start fields and tool call.
import { BridgeSession, type SessionStartFields, type ToolCall, type ToolCallHandler } from '../index.js'

// A declared start field keeps its type; a field a newer server reads is allowed.
export const start = (): SessionStartFields => ({ workspacePermission: 'ask', futureField: true })

// @ts-expect-error a declared start field of the wrong type does not compile
export const wrongStart = (): SessionStartFields => ({ workspacePermission: 42 })

// The call is parsed: its tool name and input are typed.
export const toolCall: ToolCallHandler = async (call: ToolCall) => ({
  tool: call.toolName.toUpperCase(),
  keys: Object.keys(call.input),
  owner: call.taskOwner ?? null,
})

export const typed = (serverUrl: string): BridgeSession => new BridgeSession({ serverUrl, token: 'tok', cwd: '/work', start, toolCall })
