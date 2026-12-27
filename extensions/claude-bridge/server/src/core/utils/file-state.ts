// Только ENOENT означает отсутствие. Остальные ошибки прерывают изменение файла.
import fs from 'node:fs'

export function absent(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
  throw error
}

export function readIfPresent<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    return absent(error)
  }
}

export function sizeIfPresent(file: string): number | undefined {
  return readIfPresent(() => fs.statSync(file).size)
}

export function fileSize(file: string): number {
  return sizeIfPresent(file) ?? 0
}

export function present(file: string): boolean {
  return sizeIfPresent(file) !== undefined
}

export function storageFailure(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException)?.code
  if (!code || !['EIO', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'ENOSPC', 'EROFS', 'EBUSY'].includes(code)) return
  return `Chat storage is unavailable (${code}). Check disk space and permissions, then retry.`
}
