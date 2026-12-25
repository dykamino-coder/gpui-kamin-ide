import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { HttpError } from '@kamin/bridge-client/http'
import { loadCredentials } from '../src/credentials.js'
import { StartupError, startupFailure } from '../src/startup-error.js'

test('a failed start says our own words and nothing of an unknown error', () => {
  assert.equal(startupFailure(new StartupError('BRIDGE_SERVER_URL is required')), 'BRIDGE_SERVER_URL is required')
  assert.match(startupFailure(new HttpError('transport', 'connect http://user:secret@host')), /BRIDGE_SERVER_URL does not answer/)
  assert.match(startupFailure(new HttpError('status', 'secret', 403)), /HTTP 403/)
  for (const error of [new Error('Bearer secret'), 'secret', new TypeError('secret')]) {
    assert.doesNotMatch(startupFailure(error), /secret/)
  }
  try { new URL('http://user:secret@[') } catch (error) {
    assert.match(startupFailure(error), /not a valid address/)
    assert.doesNotMatch(startupFailure(error), /secret/)
  }
})

test('it names the missing folder and the server that does not answer', async (t) => {
  const missing = path.join(os.tmpdir(), 'bridgeweb-no-such-folder')
  assert.throws(() => fs.realpathSync(missing), (error) => {
    assert.ok(startupFailure(error).startsWith(`${missing}: there is no such file or folder`))
    return true
  })
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-startup-'))
  t.after(() => fs.rmSync(storage, { recursive: true, force: true }))
  await assert.rejects(loadCredentials(storage, 'http://127.0.0.1:1', {}), (error) => {
    assert.match(startupFailure(error), /server in BRIDGE_SERVER_URL does not answer/)
    return true
  })
})
