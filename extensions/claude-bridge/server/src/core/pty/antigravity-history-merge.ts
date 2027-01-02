//! Временный индекс хранит ключи и позиции в файле. Содержимое сообщений
//! (включая base64) живёт в памяти только до записи очередной строки.
import fs from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import type Database from 'better-sqlite3'
import { linesFrom, readRange, type LineRange } from '../conversation/log-lines'
import { unavailableText } from './antigravity-media'
import { projectionOutput } from './antigravity-output'
import type { AntigravityEntry } from './antigravity-step-entries'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

export function migrationIndex(db: Database.Database) {
  db.exec(`
 PRAGMA journal_mode=OFF;
 PRAGMA synchronous=OFF;
 BEGIN;
 CREATE TABLE origins(uuid TEXT PRIMARY KEY, identity TEXT);
 CREATE TABLE native(identity TEXT PRIMARY KEY, uuid TEXT);
 CREATE TABLE old(uuid TEXT PRIMARY KEY, parent TEXT, anchor TEXT, offset INTEGER, end INTEGER, chain INTEGER DEFAULT 0);
 CREATE INDEX observations ON old(anchor,offset);
 CREATE TABLE originals(identity TEXT PRIMARY KEY, offset INTEGER, end INTEGER);
 CREATE TABLE tails(uuid TEXT PRIMARY KEY, tail TEXT);
 `)
  const origin = db.prepare('INSERT OR REPLACE INTO origins VALUES(?,?)')
  const native = db.prepare('INSERT OR REPLACE INTO native VALUES(?,?)')
  const identity = db.prepare('SELECT identity FROM origins WHERE uuid=?').pluck()
  const remap = db.prepare('SELECT uuid FROM native WHERE identity=?').pluck()
  const retain = db.prepare('INSERT OR IGNORE INTO old(uuid,parent,anchor,offset,end) VALUES(?,?,?,?,?)')
  const save = db.prepare('INSERT OR REPLACE INTO originals VALUES(?,?,?)')
  const prior = db.prepare<[string], LineRange>('SELECT offset,end FROM originals WHERE identity=?')
  const visit = db.prepare('UPDATE old SET chain=1 WHERE uuid=? AND chain=0 RETURNING parent').pluck()
  const observations = db.prepare<[string, number], LineRange & { chain: number }>(
    'SELECT offset,end,chain FROM old WHERE anchor=? AND offset>? ORDER BY offset LIMIT 1',
  )
  const extend = db.prepare('INSERT OR REPLACE INTO tails VALUES(?,?)')
  const tail = db.prepare('SELECT tail FROM tails WHERE uuid=?').pluck()
  const parent = (uuid: string | null): string | null => {
    const key = uuid && (identity.get(uuid) as string | undefined)
    const mapped = (key && (remap.get(key) as string)) || uuid
    return (tail.get(mapped ?? '') as string | undefined) ?? mapped
  }
  let indexless = false
  function record(uuid: string, key: string, full: boolean) {
    indexless ||= key.startsWith('record:')
    origin.run(uuid, key)
    if (full) native.run(key, uuid)
  }

  async function merge(existing: number, full: number, next: string, last: string | null, retryMedia: boolean) {
    let deadline = performance.now() + 4
    const { emit, flush } = projectionOutput(next)
    const pause = async () => {
      await flush()
      await setImmediate()
      deadline = performance.now() + 4
    }
    if (!db.prepare('SELECT 1 FROM native LIMIT 1').get() && db.prepare('SELECT 1 FROM origins LIMIT 1').get())
      throw new Error('Full native transcript incomplete for migration')
    let splice = false
    let anchor = ''
    let end = 0
    for (const row of linesFrom(existing, 0, fs.fstatSync(existing).size)) {
      const entry: AntigravityEntry = JSON.parse(row.line.toString())
      const key = identity.get(entry.uuid) as string | undefined
      if (key) {
        // Даже корректный префикс не даёт права убрать ещё не перенесённые шаги.
        if (!remap.get(key)) throw new Error('Full native transcript incomplete for migration')
        anchor = key
        if (entry.compactMetadata || (retryMedia && row.line.includes('"source":'))) {
          splice = true
          save.run(key, row.offset, row.end)
        }
      } else splice = true
      retain.run(entry.uuid, entry.parentUuid ?? null, key ? null : anchor, row.offset, row.end)
      end = row.end
      if (performance.now() >= deadline) await pause()
    }
    if (end !== fs.fstatSync(existing).size) throw new Error('Incomplete existing projection')
    // Обычно проекция состоит целиком из шагов. В этом случае готовый файл
    // вместе с его индексом можно опубликовать без повторного кодирования.
    if (!splice) return false
    for (let id = last; id;) {
      id = visit.get(id) as string | null
      if (performance.now() >= deadline) await pause()
    }
    fs.writeFileSync(next, '', { flag: 'wx', mode: 0o600 })
    const read = ({ offset, end }: LineRange): AntigravityEntry =>
      JSON.parse(readRange(existing, offset, end).toString())
    const append = (entry: AntigravityEntry) => {
      entry.parentUuid = parent(entry.parentUuid ?? null)
      emit(JSON.stringify(entry) + '\n')
    }
    function* after(key: string, uuid: string) {
      let offset = -1
      for (;;) {
        const row = observations.get(key, offset)
        if (!row) break
        offset = row.offset
        const entry = read(row)
        append(entry)
        if (row.chain) extend.run(uuid, entry.uuid)
        if (performance.now() >= deadline) yield pause()
      }
    }
    for (const pending of after('', '')) await pending
    for (const { line } of linesFrom(full, 0, fs.fstatSync(full).size)) {
      const entry: AntigravityEntry = JSON.parse(line.toString())
      const key = identity.get(entry.uuid) as string
      const range = prior.get(key)
      if (range && (entry.compactMetadata || line.includes(unavailableText))) {
        const old = read(range)
        if (old.compactMetadata) entry.compactMetadata = old.compactMetadata
        retainMedia(entry.message?.content, old.message?.content)
      }
      append(entry)
      for (const pending of after(key, entry.uuid)) await pending
      if (performance.now() >= deadline) await pause()
    }
    await flush()
    return true
  }
  return {
    record,
    merge,
    parent,
    get indexless() {
      return indexless
    },
  }
}

// При следующем открытии могло появиться одно вложение и исчезнуть другое.
function retainMedia(content: unknown, previous: unknown) {
  if (!Array.isArray(content) || !Array.isArray(previous)) return
  content.forEach((block: ContentBlock, i) => {
    const old = previous[i] as ContentBlock | undefined
    if (
      block.type === 'text' &&
      block.text === unavailableText &&
      (old?.type === 'image' || old?.type === 'attachment')
    )
      content[i] = old
    if (block.type === 'tool_result' && old?.type === 'tool_result') retainMedia(block.content, old.content)
  })
}
