import { enqueueState, replaceFile } from './state-writer.js'

export function replaceStateAsync(file: string, data: string, check?: () => void) {
  return enqueueState(file, async () => {
    check?.()
    await replaceFile(file, data)
  })
}
