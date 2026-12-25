// The MCP protocol revisions this repository speaks, declared once for both
// sides: KaminIDE's client to plugin MCP servers (packages/host/main/mcp) and
// the Bridge user-tools server the engines connect to (server/src/core/pty).
// A protocol version literal anywhere else fails CI (scripts/mcp_revision_gate.py).
//
// Handshake era: the client offers a revision in `initialize`; a server that
// supports it answers the same one, otherwise another it supports (the newest);
// a client that cannot speak the answer disconnects.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle#version-negotiation
// Stateless era (2026-07-28): no handshake; every request names its revision.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning

/** Handshake-era revisions, oldest first. */
export const MCP_HANDSHAKE_REVISIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'] as const
/** Stateless-era revisions (per-request `_meta`, `server/discover`). */
export const MCP_STATELESS_REVISIONS = ['2026-07-28'] as const

export type McpHandshakeRevision = (typeof MCP_HANDSHAKE_REVISIONS)[number]
export type McpStatelessRevision = (typeof MCP_STATELESS_REVISIONS)[number]
export type McpRevision = McpHandshakeRevision | McpStatelessRevision

/** The first revision: what an `initialize` without a version means. */
export const MCP_OLDEST_REVISION: McpHandshakeRevision = '2024-11-05'
/** What a Streamable HTTP server assumes for a request without MCP-Protocol-Version. */
export const MCP_HTTP_DEFAULT_REVISION: McpHandshakeRevision = '2025-03-26'
/** The first revision that requires MCP-Protocol-Version on every HTTP request after initialize. */
export const MCP_HTTP_VERSION_HEADER_SINCE: McpHandshakeRevision = '2025-06-18'
/** The only revision that lets either side send JSON-RPC batches. */
export const MCP_BATCH_REVISION: McpHandshakeRevision = '2025-03-26'

/** KaminIDE's client speaks both eras. It first asks a server for the newest
 *  stateless revision (`server/discover`); a server that does not speak one gets
 *  `initialize` with the newest handshake revision. */
export const MCP_CLIENT_STATELESS_REVISIONS: readonly McpStatelessRevision[] = MCP_STATELESS_REVISIONS
export const MCP_CLIENT_STATELESS_OFFER: McpStatelessRevision = '2026-07-28'
/** Handshake revisions the client accepts in an `initialize` answer, and the one it offers. */
export const MCP_CLIENT_REVISIONS: readonly McpHandshakeRevision[] = MCP_HANDSHAKE_REVISIONS
export const MCP_CLIENT_OFFER: McpHandshakeRevision = '2025-11-25'

/** The Bridge user-tools server: every handshake revision, and 2026-07-28 per request. */
export const MCP_SERVER_HANDSHAKE_REVISIONS: readonly McpHandshakeRevision[] = MCP_HANDSHAKE_REVISIONS
export const MCP_SERVER_STATELESS_REVISION: McpStatelessRevision = '2026-07-28'

export function isMcpHandshakeRevision(value: unknown): value is McpHandshakeRevision {
  return (MCP_HANDSHAKE_REVISIONS as readonly unknown[]).includes(value)
}

export function isMcpStatelessRevision(value: unknown): value is McpStatelessRevision {
  return (MCP_STATELESS_REVISIONS as readonly unknown[]).includes(value)
}

/** Whether `revision` is `floor` or newer (revisions are ISO dates). */
export function mcpRevisionAtLeast(revision: McpRevision, floor: McpRevision): boolean {
  return revision >= floor
}

/** The server's `initialize` answer: the requested revision when it supports it,
 *  otherwise its newest handshake revision (never an echo of an unknown one). */
export function answerMcpInitialize(requested: unknown): McpHandshakeRevision {
  if (requested === undefined || requested === null) return MCP_OLDEST_REVISION
  return MCP_SERVER_HANDSHAKE_REVISIONS.includes(requested as McpHandshakeRevision)
    ? (requested as McpHandshakeRevision)
    : MCP_SERVER_HANDSHAKE_REVISIONS[MCP_SERVER_HANDSHAKE_REVISIONS.length - 1]!
}

/** A server answered a revision this client does not speak: shown to the user, never retried. */
export interface McpRevisionRefusal {
  kind: 'mcp-revision-refused'
  server: string
  offered: McpRevision
  answered: string
  supported: readonly McpRevision[]
  message: string
}

/** The client's reading of a server's `initialize` answer. */
export function acceptMcpInitialize(
  server: string,
  answered: unknown,
  offered: McpHandshakeRevision = MCP_CLIENT_OFFER,
): { ok: true; revision: McpHandshakeRevision } | { ok: false; refusal: McpRevisionRefusal } {
  // A server that names no revision (required, but some omit it) is read as the first one.
  if (answered === undefined || answered === null) return { ok: true, revision: MCP_OLDEST_REVISION }
  if (MCP_CLIENT_REVISIONS.includes(answered as McpHandshakeRevision)) return { ok: true, revision: answered as McpHandshakeRevision }
  const shown = typeof answered === 'string' ? answered.slice(0, 64) : String(JSON.stringify(answered)).slice(0, 64)
  return {
    ok: false,
    refusal: {
      kind: 'mcp-revision-refused',
      server,
      offered,
      answered: shown,
      supported: MCP_CLIENT_REVISIONS,
      message: `MCP server "${server}" answered protocol ${shown}; this client offered ${offered} and speaks ${MCP_CLIENT_REVISIONS.join(', ')}.`,
    },
  }
}

/** The client's reading of the revisions a stateless server supports (its
 *  `server/discover` result or UnsupportedProtocolVersionError): the newest one
 *  both speak; otherwise `handshake` says whether `initialize` may still agree
 *  one (a dual-era server), and the refusal names both lists. */
export function pickMcpStatelessRevision(
  server: string,
  supported: unknown,
  offered: McpStatelessRevision = MCP_CLIENT_STATELESS_OFFER,
): { ok: true; revision: McpStatelessRevision } | { ok: false; handshake: boolean; refusal: McpRevisionRefusal } {
  const listed = Array.isArray(supported) ? supported.filter((value): value is string => typeof value === 'string') : []
  const revision = [...MCP_CLIENT_STATELESS_REVISIONS].reverse().find((candidate) => listed.includes(candidate))
  if (revision) return { ok: true, revision }
  const speaks = [...MCP_CLIENT_REVISIONS, ...MCP_CLIENT_STATELESS_REVISIONS]
  const shown = listed.join(', ').slice(0, 128) || 'none'
  return {
    ok: false,
    handshake: listed.some((value) => MCP_CLIENT_REVISIONS.includes(value as McpHandshakeRevision)),
    refusal: {
      kind: 'mcp-revision-refused',
      server,
      offered,
      answered: shown,
      supported: speaks,
      message: `MCP server "${server}" supports protocol ${shown}; this client offered ${offered} and speaks ${speaks.join(', ')}.`,
    },
  }
}
