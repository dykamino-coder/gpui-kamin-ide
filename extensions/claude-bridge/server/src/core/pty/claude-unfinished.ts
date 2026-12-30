// Claude Code can exit before it journals the answer its stream showed.
// Append only text, never a partial tool invocation, hidden reasoning or a
// user interruption. The next --resume reads this very same assistant row.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { lastUuidIn } from '../conversation/log-read'
import { transcriptPathOf } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { nativeConversationIdentity } from './session-conversation-identity'
import { missingText } from './switch-turn'
import { finishUnwritten } from './unfinished-answer'

export function finishClaudeAnswer(session: PtySession): void {
  finishUnwritten(session, (shown) => {
    const nativeId = nativeConversationIdentity(session)
    const file = session.conversation
      ? nativeId && transcriptPathOf(session.settingsDir, nativeId)
      : session.jsonlWatcher?.getFilePath()
    if (!file || !nativeId || path.basename(file) !== nativeId + '.jsonl') return []
    let parent = lastUuidIn(file)
    if (!parent) return []
    const rows = missingText(nativeId, file, shown, undefined).map(({ timestamp, message }) => {
      const uuid = randomUUID()
      const row = {
        type: 'assistant' as const,
        parentUuid: parent,
        uuid,
        timestamp,
        sessionId: nativeId,
        isSidechain: false,
        isAbortedMidStream: true,
        userType: 'external',
        cwd: session.settingsDir,
        message: {
          ...message!,
          type: 'message',
          model: session.model ?? undefined,
          stop_reason: null,
          stop_sequence: null,
        },
      }
      parent = uuid
      return row
    })
    if (rows.length) {
      // Never concatenate onto a torn last line. The normal resume repair
      // still owns that line and its backup.
      const fd = fs.openSync(file, 'r')
      const end = Buffer.alloc(1)
      try {
        fs.readSync(fd, end, 0, 1, fs.fstatSync(fd).size - 1)
      } finally {
        fs.closeSync(fd)
      }
      const prefix = end[0] === 10 ? '' : '\n'
      fs.appendFileSync(file, prefix + rows.map((row) => JSON.stringify(row) + '\n').join(''))
    }
    return rows
  })
}
