import { feedKind, serviceFailure, taskState } from './services/index.js'
import type { ChatRow } from './chat-row.js'
import { members } from './turn-step-rows.js'

/** Service summaries share the same provenance classifier as conversation counts. */
export function serviceCounts(rows: readonly ChatRow[]) {
  let taskFailed = 0, taskCompleted = 0, taskStopped = 0, taskRunning = 0, teammateReports = 0, serviceEvents = 0, serviceFailed = 0
  let noticesOnly = rows.length > 0
  for (const row of rows.flatMap(members)) {
    switch (feedKind(row)) {
      case 'tool': case 'thought': case 'action': case 'human': case 'assistant': noticesOnly = false; break
      case 'task': {
        const status = taskState(row)
        if (status === 'failed') taskFailed++
        else if (status === 'completed') taskCompleted++
        else if (status === 'stopped' || status === 'cancelled') taskStopped++
        else if (status === 'running') taskRunning++
        break
      }
      case 'teammate': teammateReports++; break
      case 'system':
        if (serviceFailure(row)) serviceFailed++
        else serviceEvents++
        break
    }
  }
  return { noticesOnly, taskFailed, taskCompleted, taskStopped, taskRunning, teammateReports, serviceEvents, serviceFailed }
}
