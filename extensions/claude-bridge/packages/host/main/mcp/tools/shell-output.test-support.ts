import fs, { type FileHandle } from 'node:fs/promises'
import { vi } from 'vitest'

/** Keep the real output path and file lifetime while controlling a write or close. */
export function interceptOutput(actions: {
  write?: (file: FileHandle, bytes: Buffer) => number | Promise<number>
  close?: () => void
}) {
  const open = fs.open
  return vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
    const file = await open(...args)
    return {
      write: async (buffer: Buffer, offset: number, length: number) => {
        const part = buffer.subarray(offset, offset + length)
        if (actions.write) return { bytesWritten: await actions.write(file, part), buffer }
        return file.write(part)
      },
      close: async () => {
        await file.close()
        actions.close?.()
      },
    } as unknown as FileHandle
  })
}
