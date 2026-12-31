import { transcriptStorage, utf8Text } from './transcript-storage.js'

export const initialWindow = (count: number): number => Math.max(256 * 1024, count * 4096)

/** The first line of a mid-file read can be a fragment of a large row.
 *  Only a window starting at byte zero can keep it. */
export async function mirrorLines(file: string, bytes: number, before?: number): Promise<string[]> {
  const fh = await transcriptStorage().open(file)
  try {
    const end = before ?? (await fh.stat()).size
    if (!end) return []
    const window = Math.min(end, bytes)
    const start = end - window
    const buf = new Uint8Array(window)
    const { bytesRead } = await fh.read(buf, 0, window, start)
    const lines = utf8Text(buf, 0, bytesRead).split('\n')
    if (start > 0) lines.shift()
    return lines
  } finally { await fh.close() }
}
