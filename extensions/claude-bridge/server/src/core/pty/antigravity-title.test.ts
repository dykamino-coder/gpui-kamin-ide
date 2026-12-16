import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { antigravityTitle } from './antigravity-title'

it('does not hold the Bridge event loop while the CLI writes a title, and reads the next commit', () => {
  const root = testDirectorySync(path.join(os.tmpdir(), 'agy-title-'))
  const file = path.join(root, 'conversation_summaries.db')
  try {
    expect(antigravityTitle(root, 'chat')).toBeUndefined()
    expect(fs.existsSync(file)).toBe(false)
    const writer = new Database(file)
    try {
      writer.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)')
      writer.exec('BEGIN EXCLUSIVE')
      writer.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run('chat', '  New title  ')
      const start = performance.now()
      const duringWrite = antigravityTitle(root, 'chat')
      const elapsed = performance.now() - start
      writer.exec('COMMIT')
      expect(duringWrite).toBeUndefined()
      expect(antigravityTitle(root, 'chat')).toBe('New title')
      expect(elapsed).toBeLessThan(250)
    } finally {
      writer.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
