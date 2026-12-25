import { conversationRecordKind } from '../session/conversation-records.js'
import type { ChatRow } from './chat-row.js'
import { members } from './turn-step-rows.js'
import { parseTaskNotification, taskNotificationText } from '../session/task-notification.js'

/** Service summaries share the same provenance classifier as conversation counts. */
export function serviceCounts(rows: readonly ChatRow[]) {
  let taskFailed = 0, taskCompleted = 0, taskStopped = 0, taskRunning = 0, teammateReports = 0, serviceEvents = 0, serviceFailed = 0
  for (const row of rows.flatMap(members)) {
    switch (conversationRecordKind(row)) {
      case 'task': {
        const task = parseTaskNotification(taskNotificationText(row) ?? '')
        if (task?.status === 'failed') taskFailed++
        else if (task?.status === 'completed') taskCompleted++
        else if (task?.status === 'stopped' || task?.status === 'cancelled') taskStopped++
        else if (task?.status === 'running') taskRunning++
        break
      }
      case 'teammate': teammateReports++; break
      case 'system':
        if (row.subtype === 'api_error' || row.level === 'error') serviceFailed++
        else serviceEvents++
        break
    }
  }
  return { taskFailed, taskCompleted, taskStopped, taskRunning, teammateReports, serviceEvents, serviceFailed }
}
