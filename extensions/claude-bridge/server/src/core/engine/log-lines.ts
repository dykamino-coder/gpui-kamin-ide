// The lines of a log as bytes, one at a time: a long log is neither held in
// memory nor read in one blocking pass (a shared server answers every other
// user meanwhile).
import type { FileHandle } from 'node:fs/promises'
import { LongWork } from '../utils/long-work'

const READ_CHUNK_BYTES = 1024 * 1024

/** Hands every whole line of bytes `from` to `to` to `take`, without its line
 *  end, and returns what stands after the last one. The bytes are borrowed: they
 *  hold until `take` is done. */
export async function eachLine(
  fh: FileHandle,
  from: number,
  to: number,
  take: (line: Buffer, start: number) => void | Promise<void>,
): Promise<Buffer> {
  const [buf, work] = [Buffer.allocUnsafe(READ_CHUNK_BYTES), new LongWork()]
  let carry: Buffer[] = []
  let lineStart = from
  let pos = from
  while (pos < to) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(READ_CHUNK_BYTES, to - pos), pos)
    if (bytesRead === 0) break
    let next = 0
    for (let nl = buf.indexOf(10); nl !== -1 && nl < bytesRead; nl = buf.indexOf(10, next)) {
      const piece = buf.subarray(next, nl)
      const done = take(carry.length ? Buffer.concat([...carry, piece]) : piece, lineStart)
      if (done) await done
      carry = []
      next = nl + 1
      lineStart = pos + next
      if (work.over()) await work.pause()
    }
    if (next < bytesRead) carry.push(Buffer.from(buf.subarray(next, bytesRead)))
    pos += bytesRead
  }
  return Buffer.concat(carry)
}
