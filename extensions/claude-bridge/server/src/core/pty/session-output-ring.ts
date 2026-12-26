// The console's recent output, kept for a client that attaches again.
import type { PtySession } from '../types/pty'
import {
  OUTPUT_BUFFER_MAX_BYTES,
  OUTPUT_BUFFER_MAX_LINES,
  OUTPUT_BUFFER_SLACK_BYTES,
  OUTPUT_BUFFER_SLACK_LINES,
} from './session-output-patterns'

export function keepConsoleOutput(session: PtySession, data: string): void {
  // Also push to session outputBuffer for snapshot on user input. Byte total
  // is tracked incrementally — the old code re-summed the whole ≤5000-line
  // buffer on EVERY chunk, and the CLI TUI repaints many chunks/sec, so at N
  // sessions that alone burned a core (25× worse since the 200→5000 bump).
  const lines = data.split('\n')
  // Push line-by-line — NEVER `push(...lines)`: spreading a big chunk's lines
  // (a `cat` of a large file, a base64 blob) into call args throws
  // `RangeError: Maximum call stack size exceeded` past ~100k args, which would
  // escape the pty.onData callback to uncaughtException.
  // Every console arrives in arbitrary chunks (a TUI repaint, a reply that
  // streams mid-line), and the reattach replay joins entries with '\n': the
  // first piece of a chunk continues the previous entry, so the replay
  // equals the stream for every engine.
  let first = 0
  if (session.outputBuffer.length > 0) {
    session.outputBuffer[session.outputBuffer.length - 1] += lines[0]!
    session.outputBufferBytes += lines[0]!.length
    first = 1
  }
  for (let i = first; i < lines.length; i++) {
    const line = lines[i]!
    session.outputBuffer.push(line)
    session.outputBufferBytes += line.length
  }
  // Evict oldest only past cap+slack → the O(n) splice runs once per ~slack of
  // output, not every chunk (active sessions sit AT the cap). One pass trims
  // back to both caps, updating the running byte counter as it drops lines.
  if (
    session.outputBuffer.length > OUTPUT_BUFFER_MAX_LINES + OUTPUT_BUFFER_SLACK_LINES ||
    session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES + OUTPUT_BUFFER_SLACK_BYTES
  ) {
    let drop = 0
    const n = session.outputBuffer.length
    while (
      drop < n - 1 &&
      (n - drop > OUTPUT_BUFFER_MAX_LINES || session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES)
    ) {
      session.outputBufferBytes -= session.outputBuffer[drop]!.length
      drop++
    }
    if (drop > 0) session.outputBuffer.splice(0, drop)
    // A console that writes no line break keeps growing its last entry:
    // the ring keeps only that entry's newest bytes, as it keeps the newest lines.
    const last = session.outputBuffer.length - 1
    const tail = session.outputBuffer[last]!
    if (session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES && tail.length > OUTPUT_BUFFER_MAX_BYTES) {
      session.outputBuffer[last] = tail.slice(tail.length - OUTPUT_BUFFER_MAX_BYTES)
      session.outputBufferBytes -= tail.length - OUTPUT_BUFFER_MAX_BYTES
    }
  }
}
