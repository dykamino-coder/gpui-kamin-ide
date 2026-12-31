// SettingsFile holds the first queue until the dependent file commits.
// Only a failed restoration leaves a partial choice behind.
import { changeOwn } from '../own-files'
import type { CopyReport } from './found'

export async function changeTogether(report: CopyReport, retained: string, ...changes: Parameters<typeof changeOwn>) {
  try { await changeOwn(...changes) } catch (error) {
    if (!(error instanceof AggregateError)) throw error
    report.kept.add(retained)
    throw error.errors[0] ?? error
  }
}
