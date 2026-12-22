// The on-demand tool schemas agy shows an Antigravity chat.
//
// agy writes the schema of every on-demand gateway tool, and the gateway's
// instructions, into <appDir>/mcp/<server>/ (<tool>.json = {name, description,
// parameters}; instructions.md) when it connects, and the model reads them with
// `read_file` before `call_mcp_tool`. appDir is the server's one Antigravity
// home and the server is always `bridge`, so every chat of this Bridge server
// writes the same folder: a chat could read a tool another chat has, another
// chat's variant of its own tool, or another host's instructions, and the files
// outlived every chat (seen on the stand, 08.12: one folder, rewritten as a
// whole on each connect, plus a folder of an earlier gateway name).
//
// So the folder is agy's, but what a chat reads from it is its own: the gate
// lets a chat read only the schemas of tools its gateway offers (and its
// instructions), and the result of that read is replaced with the chat's own
// current schema, from the same catalog tools/list serves. The folder lives
// only while a chat of this server runs agy: it is removed when the last one
// ends, and a folder left by an earlier server goes before the first one starts.
import fs from 'node:fs'
import path from 'node:path'
import { mcpInstructions } from './mcp-instructions'
import { sessionToolAccess, sessionToolCatalog } from './mcp-session-catalog'
import { isGatewaySchemaRead } from './native-media-read'
import type { PtySession } from '../types/pty'

const INSTRUCTIONS = 'instructions.md'

type Reader = Pick<PtySession, 'registeredTools' | 'host' | 'engine' | 'gatewayInstructions'>

function gatewayFile(file: unknown, schemaRoot: string): string | undefined {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return
  if (path.resolve(path.dirname(file)) !== path.resolve(schemaRoot)) return
  const name = path.basename(file)
  return name === INSTRUCTIONS || name.endsWith('.json') ? name : undefined
}

/** Never return the shared file contents. A registration may have changed
 * between PreToolUse and PostToolUse, including removal of the tool. */
export function ownGatewaySchema(session: Reader, file: unknown, schemaRoot: string): string | undefined {
  const name = gatewayFile(file, schemaRoot)
  if (!name) return
  if (name === INSTRUCTIONS) return session.gatewayInstructions ?? mcpInstructions(false, session.host)
  const tool = sessionToolCatalog(session).tools.find((t) => `${t.name}.json` === name)
  if (!tool) return 'This tool is no longer available in this chat.'
  return JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.inputSchema })
}

/** Whether a chat may read `file`: a schema file agy wrote directly in
 *  `schemaRoot` (isGatewaySchemaRead) that is this chat's own. */
export function ownGatewaySchemaRead(session: Reader, file: unknown, schemaRoot: string): boolean {
  const name = gatewayFile(file, schemaRoot)
  if (!name || !isGatewaySchemaRead(file, schemaRoot)) return false
  return name === INSTRUCTIONS || sessionToolAccess(session, name.slice(0, -'.json'.length)) !== undefined
}

// The chats of this server running agy, per schema folder.
const holders = new Map<string, Set<string>>()

/** A chat starts agy: a folder no running chat holds is an earlier one's and goes first. */
export function holdSchemaFolder(schemaRoot: string, id: string): void {
  const root = path.resolve(schemaRoot)
  let held = holders.get(root)
  if (!held) {
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {
      // Busy (Windows): agy rewrites the folder on connect; reads stay this chat's own.
    }
    holders.set(root, (held = new Set()))
  }
  held.add(id)
}

/** A chat's agy ended: the folder goes with the last one. Repeated calls do nothing. */
export function releaseSchemaFolder(schemaRoot: string, id: string): void {
  const root = path.resolve(schemaRoot)
  const held = holders.get(root)
  if (!held?.delete(id) || held.size) return
  holders.delete(root)
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // Busy (Windows): the next chat's start removes it.
  }
}
