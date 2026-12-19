import fs from 'node:fs'
import path from 'node:path'
import { AntigravityTranscript } from './antigravity-transcript'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.antigravity-child-transcript')

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

/** The native journal of conversation `id`, beside the session's own `input`
 *  in the same brain folder: a nested child's parent is a child too. */
export function conversationJournal(input: string, id: string) {
  return path.join(path.resolve(input, '../../../..'), id, '.system_generated/logs/transcript_full.jsonl')
}

// Never follow a hook-supplied transcript path. Verify the native parent
// message independently of the creation receipt before publishing any rows.
export function verifiedChildFile(input: string, parent: string, child: string) {
  if (!uuid.test(parent) || !uuid.test(child) || parent === child) return
  const root = path.resolve(input, '../../..')
  if (path.basename(root) !== parent || path.basename(path.dirname(root)) !== 'brain') return
  const file = path.join(path.dirname(root), child, '.system_generated/logs/transcript_full.jsonl')
  if (!fs.existsSync(file) || fs.realpathSync(file) !== file) return
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1) return
  const fd = fs.openSync(file, 'r')
  try {
    let buf = Buffer.allocUnsafe(Math.min(stat.size, 4096))
    let n = fs.readSync(fd, buf, 0, buf.length, 0)
    let end = buf.subarray(0, n).indexOf(10)
    if (end < 0 && n < stat.size) {
      buf = Buffer.allocUnsafe(Math.min(stat.size, 1024 * 1024))
      n = fs.readSync(fd, buf, 0, buf.length, 0)
      end = buf.subarray(0, n).indexOf(10)
    }
    if (end < 0) return
    const first = JSON.parse(buf.toString('utf8', 0, end))
    if (first.type !== 'SYSTEM_MESSAGE' || first.source !== 'SYSTEM' || typeof first.content !== 'string') return
    const match = /<SYSTEM_MESSAGE>\n\[Message\] timestamp=\S+ sender=(\S+) priority=/.exec(first.content)
    if (match?.[1] === parent) return file
  } finally {
    fs.closeSync(fd)
  }
}

export class AntigravityChildTranscript {
  private mapper?: AntigravityTranscript
  private scheduled = false
  private final = false
  private retries = 0
  /** `owner`: the session's own conversation, whose folder holds every child's
   *  journal at any depth; `parent`: the conversation that started this child. */
  constructor(
    private readonly owner: Pick<AntigravityTranscript, 'input' | 'output'>,
    private readonly parent: string,
    private readonly child: string,
    private readonly agentType: string,
  ) {}

  // Coalesce adjacent tool events. The relay response does not wait for disk.
  update(final = false) {
    this.final ||= final
    if (this.scheduled) return
    this.scheduled = true
    setImmediate(() => this.flush())
  }

  /** A child this one started ended: its end goes into this child's journal. */
  childStopped(id: string, status: 'completed' | 'failed' | 'stopped') {
    this.flush()
    if (this.mapper) this.mapper.childStopped(id, status)
    else warnLog('AGY nested child end not recorded', { agentId: id })
  }

  private flush() {
    this.scheduled = false
    try {
      const file = verifiedChildFile(conversationJournal(this.owner.input, this.parent), this.parent, this.child)
      if (!file) {
        if (this.final && ++this.retries <= 3) setTimeout(() => this.update(), 100).unref()
        return
      }
      if (!this.mapper) {
        const slug = path.dirname(this.owner.output)
        const root = path.basename(path.resolve(this.owner.input, '../../..'))
        const dir = path.join(slug, root, 'subagents')
        if (path.basename(this.owner.output) !== root + '.jsonl') return
        for (const folder of [path.dirname(dir), dir]) {
          if (!fs.existsSync(folder)) fs.mkdirSync(folder, { mode: 0o700 })
          if (fs.realpathSync(folder) !== folder) return
        }
        const base = path.join(dir, 'agent-' + this.child)
        if (
          fs.existsSync(base + '.jsonl') &&
          (fs.realpathSync(base + '.jsonl') !== base + '.jsonl' || fs.lstatSync(base + '.jsonl').nlink !== 1)
        )
          return
        if (!fs.existsSync(base + '.meta.json'))
          fs.writeFileSync(base + '.meta.json', JSON.stringify({ engine: 'antigravity', agentType: this.agentType }), {
            flag: 'wx',
            mode: 0o600,
          })
        this.mapper = new AntigravityTranscript(file, base + '.jsonl', this.child, (why) =>
          warnLog('AGY child projection', { why }),
        )
      }
      const before = this.mapper.bytesRead
      this.mapper.drain()
      if (this.mapper.caughtUp) return
      if (this.mapper.bytesRead - before >= 4 * 1024 * 1024) this.update()
      else if (this.final && ++this.retries <= 3) setTimeout(() => this.update(), 100).unref()
    } catch {
      warnLog('AGY child transcript unavailable', { agentId: this.child })
    }
  }
}
