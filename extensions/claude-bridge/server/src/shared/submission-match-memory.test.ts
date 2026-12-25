import { Session } from 'node:inspector/promises'
import type { HeapProfiler } from 'node:inspector'
import { describe, expect, it } from 'vitest'
import { matchSubmissionQueue, type QueueEntry } from '@kamin/bridge-submissions'

function allocatedBytes(node: HeapProfiler.SamplingHeapProfileNode): number {
  return node.selfSize + node.children.reduce((sum, child) => sum + allocatedBytes(child), 0)
}

describe('submission matching allocation budget', () => {
  it.each(['claude', 'codex', 'antigravity'])('does not copy unrelated large %s history', async (engine) => {
    // Decode separate transcript rows before sampling, as a JSONL reader would.
    const entries: QueueEntry[] = Array.from({ length: 8000 }, (_, index) => ({
      type: 'user',
      engine,
      uuid: `row-${index}`,
      _ord: index,
      message: { content: Buffer.from(`${index} ${'history paragraph '.repeat(250)}`).toString() },
    }))
    const inputBytes = entries.reduce((sum, row) => sum + Buffer.byteLength(row.message!.content as string), 0)
    const answer: QueueEntry = {
      type: 'user',
      engine,
      uuid: 'answer',
      _ord: entries.length,
      message: { content: 'pending prompt' },
    }
    entries.push(answer)
    const item = { id: 'pending', engine, content: 'pending prompt', enqueuedAt: 0, afterOrd: 0 }
    const inspector = new Session()
    inspector.connect()
    try {
      // Count short-lived allocations too; retained heap alone misses this regression.
      const sampling = {
        samplingInterval: 16384,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      }
      await inspector.post('HeapProfiler.startSampling', sampling)
      const matches = matchSubmissionQueue([item], entries)
      const { profile } = await inspector.post('HeapProfiler.stopSampling')
      expect(matches).toEqual([{ item, entry: answer }])
      // Allow ample space for row identities without another history-sized text copy.
      expect(allocatedBytes(profile.head)).toBeLessThan(inputBytes / 4)
    } finally {
      inspector.disconnect()
    }
  })
})
