//! Собираем замену отдельно. До готовности журнала, указателя и индекса
//! видна прежняя история, в том числе при ошибке проекции.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { present } from '../utils/file-state'
import type { Cursor } from './antigravity-cursor'
import { migrationIndex } from './antigravity-history-merge'
import { NativeTranscriptFile } from './antigravity-native-file'
import { backupDamaged, finishPublication } from './antigravity-projection-repair'
import { StepLedger } from './antigravity-step-ledger'

export interface Replay {
  legacyOffsets: boolean
  indexOnly: boolean
  record(uuid: string, identity: string): void
}

interface Projected {
  cursor: Cursor
  ledger: StepLedger
  caughtUp: boolean
}

export interface Migration {
  input: string
  output: string
  cursor: Cursor
  damaged: boolean
  project(source: string, output: string, replay: Replay): Promise<Projected>
}

function stamp(file: string) {
  if (!present(file)) return ''
  const { size, mtimeNs, ino } = fs.statSync(file, { bigint: true })
  return `${size}:${mtimeNs}:${ino}`
}

export async function migrateSource({ input, output, cursor, damaged, project }: Migration) {
  if (!present(input)) throw new Error('Full native transcript unavailable for migration')
  const snapshot = () => [output, output + '.cursor', output + '.steps'].map(stamp).join('/')
  const before = snapshot()
  const work = output + '.migrate-' + randomUUID()
  fs.mkdirSync(work, { mode: 0o700 })
  const publish = path.join(work, 'publish')
  const next = path.join(publish, 'next')
  const stage = path.join(work, 'full')
  let db: Database.Database | undefined
  try {
    fs.mkdirSync(publish)
    db = new Database(path.toNamespacedPath(path.join(work, 'index.db')))
    const index = migrationIndex(db)
    const prior = cursor.source ?? path.join(path.dirname(input), 'transcript.jsonl')
    const replay = async (source: string, target: string, indexOnly: boolean, legacyOffsets = false) => {
      await setImmediate()
      return project(source, target, {
        legacyOffsets,
        indexOnly,
        record: (uuid, key) => index.record(uuid, key, !indexOnly),
      })
    }
    if (prior !== input && present(prior)) await replay(prior, path.join(work, 'old'), true)
    const full = await replay(input, stage, false)
    if (!full.caughtUp) throw new Error('Full native transcript incomplete for migration')
    // Только старые записи без номера шага могли именоваться по концу строки.
    if (index.indexless && present(prior)) await replay(prior, path.join(work, 'legacy'), true, true)
    let merged: boolean
    const handles: number[] = []
    const open = (file: string, mode = 'r') => {
      const fd = fs.openSync(file, mode, 0o600)
      handles.push(fd)
      return fd
    }
    try {
      const existing = present(output) ? open(output) : open(path.join(work, 'empty'), 'w+')
      merged = await index.merge(existing, open(stage), next, cursor.parent, !!full.cursor.retryMedia)
    } finally {
      for (const fd of handles) fs.closeSync(fd)
    }
    let ledger = full.ledger
    if (!merged) {
      fs.renameSync(stage, next)
      ledger.moveTo(next + '.steps')
    } else {
      ledger = StepLedger.fresh(next + '.steps')
      let deadline = performance.now() + 4
      for (const [i, record] of full.ledger.records()) {
        if (record.parent !== undefined) record.parent = index.parent(record.parent)
        ledger.set(i, record)
        if (performance.now() >= deadline) {
          await ledger.flushReplay()
          await setImmediate()
          deadline = performance.now() + 4
        }
      }
      await ledger.flushReplay()
    }
    await setImmediate()
    const saved: Cursor = {
      ...full.cursor,
      source: input,
      output: fs.statSync(next).size,
      parent: index.parent(full.cursor.parent),
      costUsd: cursor.costUsd,
      contextTokens: cursor.contextTokens,
      title: cursor.title,
      thinkingExpanded: cursor.thinkingExpanded,
    }
    fs.writeFileSync(next + '.cursor', JSON.stringify(saved), { mode: 0o600 })
    if (damaged) await backupDamaged(output)
    // Замена последней ссылки на большой файл может синхронно освобождать
    // сотни МБ. Временную ссылку удалит асинхронная уборка каталога.
    if (present(output)) await fs.promises.link(output, path.join(work, 'retired')).catch(() => {})
    // Дописанные строки прочтём следующим проходом. Смену ветки под
    // восстановленным префиксом нельзя публиковать как готовую историю.
    const native = new NativeTranscriptFile(input, saved.input)
    const fd = fs.openSync(input, 'r')
    try {
      if (native.rewritten(fd, fs.fstatSync(fd).size, saved))
        throw new Error('Native transcript changed during migration')
    } finally {
      fs.closeSync(fd)
    }
    if (snapshot() !== before) throw new Error('Projection changed during migration')
    fs.renameSync(publish, output + '.ready')
    finishPublication(output)
    ledger.file = output + '.steps'
    return { cursor: saved, ledger }
  } finally {
    db?.close()
    await fs.promises.rm(work, { recursive: true, force: true })
  }
}
