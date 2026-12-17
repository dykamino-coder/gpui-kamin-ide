import { EventEmitter } from 'node:events'
import { vi } from 'vitest'

export class FrameSocket extends EventEmitter {
  readyState = 1
  bufferedAmount = 0
  frames: any[] = []
  send = vi.fn((raw: string, optsOrCb?: unknown, cb?: (err?: Error) => void) => {
    const frame = JSON.parse(raw)
    this.frames.push(frame)
    this.emit('frame', frame)
    if (typeof optsOrCb === 'function') (optsOrCb as (err?: Error) => void)()
    else if (typeof cb === 'function') cb()
  })

  waitForFrame(predicate: (frame: any) => boolean): Promise<void> {
    if (this.frames.some(predicate)) return Promise.resolve()
    return new Promise((resolve) => {
      const receive = (frame: any) => {
        if (!predicate(frame)) return
        this.off('frame', receive)
        resolve()
      }
      this.on('frame', receive)
    })
  }
}
