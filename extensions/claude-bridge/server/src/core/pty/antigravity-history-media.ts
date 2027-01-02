//! Конечное чтение истории. На все сетевые ожидания выделен один бюджет.
//! Пропавший файл или истёкший запрос занимает только свой блок сообщения.
import fs from 'node:fs'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { mediaData } from '../conversation/media'
import { registeredTimers } from '../utils/registered-timers'
import { antigravityMedia, unavailableMedia } from './antigravity-media'

const timers = registeredTimers('core.pty.antigravity-history-media')

export class HistoryMedia {
  private budget = 1500
  private ready?: { key: string; blocks: ContentBlock[] }
  waiting?: Promise<void>
  missing = false

  constructor(private readonly indexOnly: boolean) {}

  read(input: string, row: Record<string, unknown>, key: string, diagnostic: (reason: string) => void) {
    // Старый журнал определяет только состав записей и их идентификаторы.
    if (this.indexOnly)
      return (row.media as { mime_type?: string; uri?: string }[]).map((item) =>
        unavailableMedia(item?.mime_type?.startsWith?.('image/') || item?.uri?.startsWith?.('data:image/') || false),
      )
    const ready = this.ready
    this.ready = undefined
    if (ready?.key === key) return ready.blocks
    let failed = false
    const missing = () => {
      failed = true
      this.missing = true
    }
    const pending: Promise<void>[] = []
    const blocks = antigravityMedia(input, row, diagnostic, {
      missing,
      readFile(file, mime, index) {
        pending.push(
          fs.promises.readFile(file, 'base64').then((data) => {
            blocks[index] = { type: 'image', source: { type: 'base64', media_type: mime, data } }
          }, missing),
        )
      },
    })
    const requests: Promise<void>[] = []
    let expired = false
    blocks.forEach((block, i) => {
      if ((block.type !== 'image' && block.type !== 'attachment') || block.source.type !== 'url') return
      blocks[i] = unavailableMedia(block.type === 'image')
      if (this.budget <= 0) {
        missing()
        return
      }
      requests.push(
        mediaData(block).then((source) => {
          if (!expired) blocks[i] = { ...block, source }
        }, missing),
      )
    })
    if (!requests.length && !pending.length) return blocks
    const start = performance.now()
    if (requests.length)
      pending.push(
        new Promise<void>((resolve) => {
          const timer = timers.setTimeout(() => {
            expired = true
            this.budget = 0
            missing()
            resolve()
          }, this.budget)
          void Promise.all(requests).then(() => {
            timers.clearTimeout(timer)
            this.budget -= performance.now() - start
            resolve()
          })
        }),
      )
    this.waiting = Promise.all(pending).then(() => {
      if (failed) diagnostic('native media unavailable during history recovery')
      this.ready = { key, blocks }
    })
  }
}
