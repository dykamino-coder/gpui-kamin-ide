// Записи одного прохода. Сбрасываем до сохранения позиции чтения.
import fs from 'node:fs'

export function projectionOutput(fd: number) {
  let chunks: string[] = []
  let bytes = 0
  function flush() {
    if (!bytes) return
    fs.writeFileSync(fd, chunks.join(''))
    chunks = []
    bytes = 0
  }
  function emit(encoded: string) {
    chunks.push(encoded)
    bytes += Buffer.byteLength(encoded)
    if (bytes >= 65536) flush()
  }
  return { emit, flush }
}
