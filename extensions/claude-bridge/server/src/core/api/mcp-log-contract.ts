import { z } from 'zod'
import * as s from './schemas'

/** GET /api/dashboard/sessions/:id/mcp-log; toolSchemas: pty/tool-schema-counters.ts. */
export const mcpLogResponse = z.object({
  sessionId: s.str,
  mcpInitialized: s.bool,
  mcpLastError: s.nullableString,
  mcpCallCount: s.num,
  toolSchemas: z.object({
    listings: s.num,
    listedBytes: s.num,
    lastListBytes: s.num,
    listChanged: s.num,
    refused: s.num,
  }),
  log: z.array(s.object),
})
