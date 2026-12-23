import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { debugLog } from '../logging'

/** The line Bridge kept in the file until its rules moved to each session's own CLAUDE.md. */
const POINTER = 'Bridge standing instructions are in the CLAUDE.md at the current session working directory.\n'
/** Every full text Bridge wrote there before that starts with this heading. */
const STANDING_TEXT = /^# Open Claude Bridge — remote session\s*$/im

/** `~/.claude/CLAUDE.md` belongs to the person whose home it is: outside the
 *  container that is the user's own instructions. Bridge writes nothing there
 *  and takes back only what an earlier version of it left. */
export function removeBridgeGlobalClaudeMd(home = os.homedir()): void {
  const file = path.join(home, '.claude', 'CLAUDE.md')
  try {
    if (!fs.existsSync(file)) return
    const text = fs.readFileSync(file, 'utf-8')
    const first = text.slice(0, text.indexOf('\n') + 1 || undefined)
    if (text !== POINTER && !STANDING_TEXT.test(first)) return
    fs.rmSync(file)
    debugLog('Removed the text an earlier Bridge left in ~/.claude/CLAUDE.md')
  } catch (error) {
    debugLog('Could not check ~/.claude/CLAUDE.md', { error: String(error) })
  }
}
