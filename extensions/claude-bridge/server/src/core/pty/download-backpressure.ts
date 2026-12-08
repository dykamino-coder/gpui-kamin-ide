// Обратное давление для выгрузки расшифровки (INC-2026-0019).
//
// Цикл выгрузки слал начало, ВСЕ куски и конец подряд через сырой `ws.send`:
// без ожидания опустошения буфера, без проверки `bufferedAmount` и без отмены
// при разрыве. Куски маленькие, но соединение уже могло стоять выше
// предполагаемого предела исходящего буфера — и тогда медленный клиент копил
// работу выгрузки поверх обычного трафика сессии.
//
// Обычный защищённый отправитель (`sendToClient`) здесь НЕ годится: за
// пределом он БРОСАЕТ кадр. Для потока и журнала это самолечится повторной
// доставкой, а у выгрузки повторной доставки нет — брошенный кусок означает
// молча испорченный файл у пользователя. Поэтому давление здесь без потерь:
// ждём, пока буфер опустеет, а если он не опустеет — выгрузка честно
// прекращается с ошибкой.

import fsp, { type FileHandle } from 'fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'string_decoder'

export interface DrainableSocket {
  readonly readyState: number
  readonly bufferedAmount: number
}

export type DrainOutcome = 'ready' | 'closed' | 'timeout'

export interface DrainOptions {
  /** Порог, выше которого новый кусок не отправляется. */
  limit: number
  /** Пауза между проверками. */
  pollMs: number
  /** Сколько всего ждать опустошения, прежде чем признать соединение мёртвым. */
  timeoutMs: number
  /** Подменяемы в тестах: иначе проверка ждала бы настоящие секунды. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const OPEN = 1

/**
 * Дождаться места в исходящем буфере.
 *
 * Возвращает `closed`, если соединение закрылось, и `timeout`, если буфер так
 * и не опустел. Оба исхода означают «дальше слать нельзя» — и вызывающий
 * обязан прекратить выгрузку, а не досылать куски в никуда.
 */
export async function waitForDrain(ws: DrainableSocket, opts: DrainOptions): Promise<DrainOutcome> {
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = now() + opts.timeoutMs
  // Уступить циклу событий ПЕРЕД первой же проверкой. Без этого при свободном
  // буфере выгрузка снова шла бы подряд, и буферу неоткуда было бы опустеть:
  // доказательство карточки — все отправки происходили до микрозадачи,
  // запланированной первой из них.
  await sleep(0)
  for (;;) {
    if (ws.readyState !== OPEN) return 'closed'
    if (ws.bufferedAmount <= opts.limit) return 'ready'
    if (now() >= deadline) return 'timeout'
    await sleep(opts.pollMs)
  }
}

export interface ChunkSocket extends DrainableSocket {
  send(data: string): void
}

/** 'truncated': the file ended before `total` bytes were read. */
export type StreamOutcome = DrainOutcome | 'truncated'

/**
 * Stream `[0, total)` of a file to the socket as `jsonl:download-chunk` frames
 * of at most `chunkBytes` source bytes, waiting for drain before each. Only one
 * chunk is in memory; a UTF-8 character split by a chunk edge is carried over
 * by the decoder. Returns null when every byte was sent, else why it stopped.
 * `extra` fields (the transfer id) go into every frame.
 */
export async function streamFileChunks(
  ws: ChunkSocket,
  file: string | FileHandle,
  total: number,
  chunkBytes: number,
  drain: DrainOptions,
  extra: Record<string, unknown> = {},
): Promise<StreamOutcome | null> {
  const decoder = new StringDecoder('utf8')
  const fh = typeof file === 'string' ? await fsp.open(file, 'r') : file
  try {
    const buf = Buffer.allocUnsafe(chunkBytes)
    for (let sent = 0; sent < total;) {
      const gate = await waitForDrain(ws, drain)
      if (gate !== 'ready') return gate
      const { bytesRead } = await fh.read(buf, 0, Math.min(chunkBytes, total - sent), sent)
      // A short file is never a complete transfer.
      if (bytesRead === 0) return 'truncated'
      sent += bytesRead
      let chunk = decoder.write(buf.subarray(0, bytesRead))
      if (sent >= total) chunk += decoder.end()
      ws.send(JSON.stringify({ type: 'jsonl:download-chunk', ...extra, chunk, sent, total }))
    }
    return null
  } finally {
    if (typeof file === 'string') await fh.close()
  }
}

export interface DownloadOptions {
  /** Files up to this size go in one download-response frame. */
  chunkBytes: number
  drain: DrainOptions
  /** The client's id for this transfer (echoed on every frame); minted when absent. */
  transferId?: string
}

// One transfer per connection: chunks of two transfers would interleave on it.
const transferring = new WeakSet<object>()

/**
 * Send a transcript over the session socket. Every frame names its
 * `transferId`; the byte count comes from the open descriptor, and a file that
 * ends early is an error, never a `download-end`. A second request while one
 * runs on the same connection is refused before any of its frames. Clients
 * that ignore `transferId` keep working: they never see two transfers at once.
 */
export async function sendTranscriptDownload(ws: ChunkSocket, filePath: string, opts: DownloadOptions): Promise<void> {
  const transferId = opts.transferId ?? randomUUID()
  const fail = (error: string) => {
    if (ws.readyState === OPEN)
      ws.send(JSON.stringify({ type: 'jsonl:download-response', transferId, content: null, fileName: null, error }))
  }
  if (transferring.has(ws)) return fail('Another transcript download is already in progress on this connection')
  transferring.add(ws)
  try {
    const fileName = path.basename(filePath)
    const fh = await fsp.open(filePath, 'r')
    try {
      const total = (await fh.stat()).size
      if (total <= opts.chunkBytes) {
        const buf = Buffer.allocUnsafe(total)
        let read = 0
        while (read < total) {
          const { bytesRead } = await fh.read(buf, read, total - read, read)
          if (bytesRead === 0) break
          read += bytesRead
        }
        if (read < total) return fail(incomplete(read, total))
        ws.send(
          JSON.stringify({ type: 'jsonl:download-response', transferId, content: buf.toString('utf8'), fileName }),
        )
        return
      }
      ws.send(JSON.stringify({ type: 'jsonl:download-begin', transferId, fileName, total }))
      let sent = 0
      const counting: ChunkSocket = {
        get readyState() {
          return ws.readyState
        },
        get bufferedAmount() {
          return ws.bufferedAmount
        },
        send: (data: string) => {
          sent = (JSON.parse(data) as { sent: number }).sent
          ws.send(data)
        },
      }
      const outcome = await streamFileChunks(counting, fh, total, opts.chunkBytes, opts.drain, { transferId })
      if (outcome === null) ws.send(JSON.stringify({ type: 'jsonl:download-end', transferId, fileName, total, sent }))
      else if (outcome === 'truncated') fail(incomplete(sent, total))
      // Молчания быть не должно: клиент обязан узнать, что файл неполон.
      else if (outcome === 'timeout') fail('Download aborted: the connection did not drain')
    } finally {
      await fh.close()
    }
  } catch (err) {
    fail(`Failed to read file: ${String(err)}`)
  } finally {
    transferring.delete(ws)
  }
}

const incomplete = (sent: number, total: number) =>
  `Download incomplete: the transcript ended after ${sent} of ${total} bytes`
