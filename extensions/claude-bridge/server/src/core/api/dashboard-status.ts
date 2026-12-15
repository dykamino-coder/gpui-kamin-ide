import { z } from 'zod'
import * as s from './schemas'

export const dashboardStatus = z.object({
  service: s.str,
  version: s.str,
  mode: s.str,
  host: s.str,
  port: s.num,
  debug: s.bool,
  verbose: s.bool,
  sessions: s.sessionCounts,
  os: s.str,
  nodeVersion: s.str,
  codex: s.object,
  db: z.object({ type: s.str, version: s.nullableString, sizeBytes: s.num }),
  chatDisk: z
    .object({
      byEngine: z.record(z.string(), s.num),
      sharedBytes: s.num,
      totalBytes: s.num,
      estimated: s.bool,
      partial: s.bool,
      measuredAt: s.str,
      volume: z.object({ availableBytes: s.num, totalBytes: s.num }).nullable(),
    })
    .nullable()
    .optional(),
  system: s.object,
})
