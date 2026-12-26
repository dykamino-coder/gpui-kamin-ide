import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { TaskRecord } from '../src/core/pty/mcp-task-record'

/** Historical state, in the real persisted format, without serial fsyncs for fixture setup. */
export async function writeTaskHistory(directory: string, records: TaskRecord[]) {
  for (let offset = 0; offset < records.length; offset += 32) {
    await Promise.all(
      records
        .slice(offset, offset + 32)
        .map((record) => fs.writeFile(path.join(directory, record.taskId + '.json'), JSON.stringify(record))),
    )
  }
}
