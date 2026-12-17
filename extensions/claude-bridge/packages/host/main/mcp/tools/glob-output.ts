// Glob receives absolute paths terminated by NUL. Bound bytes as well as
// records so deep paths cannot grow a single worker response without limit.
export const GLOB_BYTES = 32 * 1024 * 1024;

// The caller owns the worker response or stdout chunk. Normalize in place
// before decoding: ASCII backslash cannot be part of a multibyte UTF-8 code
// point. Replacing it in each string creates a rope per directory on Windows.
function paths(data: Buffer, end: number, limit: number): string[] {
  if (process.platform === "win32" && data.includes(92)) {
    for (let i = 0; i < end; i++) if (data[i] === 92) data[i] = 47;
  }
  const text = data.toString("utf8", 0, end);
  const batch = text.split("\0", limit);
  if (!batch.includes("")) return batch;
  // A repeated separator is not a file and must not consume the limit.
  const files: string[] = [];
  for (let start = 0; start < text.length && files.length < limit;) {
    const at = text.indexOf("\0", start);
    const stop = at < 0 ? text.length : at;
    if (stop > start) files.push(text.slice(start, stop));
    start = stop + 1;
  }
  return files;
}

export class GlobOutput {
  files: string[] = [];
  private pending: Buffer[] = [];
  private bytes = 0;
  capped = false;

  constructor(private readonly limit: number) {}

  // Only the path crossing a chunk boundary needs a copy. Never return
  // an unterminated tail as an existing file, even when clipped mid-UTF8.
  append(chunk: Buffer): void {
    if (this.capped || !chunk.length) return;
    const room = GLOB_BYTES - this.bytes;
    let data = chunk.length > room ? chunk.subarray(0, room) : chunk;
    this.bytes += data.length;
    if (chunk.length > room) this.capped = true;
    if (this.pending.length) {
      const first = data.indexOf(0);
      if (first < 0) {
        this.pending.push(data);
        return;
      }
      if (this.files.length === this.limit) {
        this.capped = true;
        return;
      }
      this.pending.push(data.subarray(0, first));
      const file = Buffer.concat(this.pending);
      this.files.push(paths(file, file.length, 1)[0]!);
      this.pending.length = 0;
      data = data.subarray(first + 1);
    }
    const end = data.lastIndexOf(0);
    if (end + 1 < data.length) this.pending.push(data.subarray(end + 1));
    if (end < 0) return;
    const left = this.limit - this.files.length;
    const batch = paths(data, end, left + 1);
    if (batch.length > left) {
      batch.length = left;
      this.capped = true;
    }
    if (!this.files.length) this.files = batch;
    else for (const file of batch) this.files.push(file);
  }

  result(truncated = false) {
    return {
      files: this.files,
      capped: truncated || this.capped || this.pending.length > 0,
    };
  }
}
