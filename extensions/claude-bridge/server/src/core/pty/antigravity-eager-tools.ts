// Which gateway tools agy loads up front (mcp_config.json `tools.<name>.eager`),
// and whether agy really declared them to the model.
//
// agy fits every up-front tool declaration into one customization token budget
// shared with skills, workflows and subagents, and when the declarations do not
// fit it keeps the smallest ones and drops the rest without a message: neither
// `eager` nor the tools/list mark `_meta["antigravity/alwaysLoad"]` exempts a
// tool (agy 1.5.24, probes in a clean workspace, 06.12). A dropped up-front tool
// is not offered on demand either. With a client that brings many external MCP
// tools the large built-in ones (Read, Edit, Glob, Grep, Bash, PowerShell) were
// the ones dropped, and the chat could not touch a file.
//
// Lazy mode declares the shared up-front set (config/tool-schemas.ts
// upFrontTool: file, shell, history and interactive tools), the
// common client tools reserved since 06.12 (AGY_RESERVED) and Bridge's
// plan/skills tools. Every other tool uses the discovery external tools use:
// agy lists each name to the model, which reads its schema from
// <appDir>/mcp/bridge/<tool>.json and calls it with `call_mcp_tool` (both pass
// antigravity-tool-gate.ts).
import { open } from 'node:fs/promises'
import { WORKSPACE_SKILLS_GUIDANCE } from './session-tool-guidance'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'
import { antigravityAllEager, TOOL_SCHEMA_MODE, upFrontTool, type ToolSchemaMode } from '../config/tool-schemas'

/** Kept up front on agy beyond the shared set until a live agy pass shows the
 *  06.12 case holds without them. */
const AGY_RESERVED = new Set(['BashOutput', 'KillShell', 'WebFetch', 'TodoList', 'TodoWrite'])

function agyUpFront(name: string): boolean {
  return upFrontTool(name) || AGY_RESERVED.has(name) || WORKSPACE_SKILLS_GUIDANCE.tools.includes(name)
}

// Keep eager declarations within agy's shared budget. Retain tool descriptions,
// parameter constraints, numeric units and enum guidance, but omit per-field prose elsewhere.
// On-demand schemas and external registrations keep their complete descriptions.
export function antigravityInputSchema(name: string, schema: Record<string, unknown>) {
  if (!agyUpFront(name) || !schema.properties) return schema
  const fields = schema.properties as Record<string, Record<string, unknown>>
  const properties = Object.fromEntries(
    Object.entries(fields).map(([key, field]) => {
      if (field.type === 'number' || field.type === 'integer' || field.enum) return [key, field]
      const compact = { ...field }
      delete compact.description
      return [key, compact]
    }),
  )
  return { ...schema, properties }
}

// Only check for dropped declarations among tools requested at startup.
export function eagerBuiltin(tool: { name: string }): boolean {
  return antigravityAllEager() || agyUpFront(tool.name)
}

export interface AntigravityToolLoading {
  /** Loaded up front: declared to the model at the start of the turn. */
  eager: string[]
  /** Listed to the model by name and loaded on demand. */
  onDemand: string[]
}

/** `schemas` eager (config/tool-schemas.ts): every tool up front, none on demand. */
export function antigravityToolLoading(
  source: CatalogSource,
  schemas: ToolSchemaMode = TOOL_SCHEMA_MODE,
): AntigravityToolLoading {
  const { tools } = sessionToolCatalog(source)
  if (antigravityAllEager(schemas)) return { eager: tools.map((tool) => tool.name), onDemand: [] }
  const eager: string[] = []
  const onDemand: string[] = []
  for (const tool of tools) (agyUpFront(tool.name) ? eager : onDemand).push(tool.name)
  return { eager, onDemand }
}

/** The start of a tool's description as agy stores it with a declaration. */
function marker(description: string): string {
  return description.split('\n', 1)[0]!.slice(0, 40)
}

/**
 * Built-in tools agy did not declare to the model. agy 1.5.24 stores the
 * declarations of a conversation in `<appDir>/conversations/<id>.db` (+ `-wal`):
 * a declared tool's description is in it, a dropped one's is not (failing chat
 * 06.12: Write present, Read/Edit/Glob absent; probe: 37 kept fillers present,
 * 83 dropped absent). Undefined when the store shows no built-in at all, so an
 * unreadable or changed format never raises a false warning.
 */
export async function undeclaredBuiltins(
  file: string,
  builtins: readonly { name: string; description: string }[],
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  if (!builtins.length || signal?.aborted) return
  const pending = new Map(builtins.map((tool) => [tool.name, Buffer.from(marker(tool.description))]))
  // Descriptions are UTF-8. Keep enough bytes for a marker split across
  // reads, but never join unrelated bytes from the database and its WAL.
  const overlap = Math.max(1, ...Array.from(pending.values(), (bytes) => bytes.length)) - 1
  const buffer = Buffer.allocUnsafe(128 * 1024 + overlap)
  try {
    for (const part of [file, file + '-wal']) {
      const handle = await open(part, 'r').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' || part === file) throw error
      })
      if (!handle) continue
      try {
        // Bound work even if a live writer keeps extending the file.
        let remaining = (await handle.stat()).size
        let carry = 0
        while (remaining > 0) {
          if (signal?.aborted) return
          const { bytesRead } = await handle.read(buffer, carry, Math.min(remaining, buffer.length - carry))
          if (!bytesRead) return
          remaining -= bytesRead
          const chunk = buffer.subarray(0, carry + bytesRead)
          for (const [name, bytes] of pending) if (chunk.includes(bytes)) pending.delete(name)
          if (!pending.size) return []
          carry = Math.min(overlap, chunk.length)
          if (remaining) chunk.copy(buffer, 0, chunk.length - carry)
        }
      } finally {
        await handle.close()
      }
    }
  } catch {
    // An unavailable or changing journal must never turn a successful Stop into an error.
    return
  }
  return pending.size === builtins.length ? undefined : [...pending.keys()]
}
