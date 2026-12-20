import assert from 'node:assert/strict';
import test from 'node:test';
import { verdict } from '../probe-chat-sessions.mjs';

test('a loaded chat page passes with its tab count', () => {
  assert.deepEqual(verdict({ ok: true, value: 'loaded tabs=3' }), { done: true, ok: true, line: 'chat sessions: loaded tabs=3' });
});

test('"Sessions not loaded" fails at once with the page reason', () => {
  const v = verdict({ ok: true, value: 'failed Sessions not loaded view:start did not answer after 5 attempts (view:start) Retry' });
  assert.equal(v.done, true);
  assert.equal(v.ok, false);
  assert.equal(v.line, 'chat sessions: FAILED Sessions not loaded view:start did not answer after 5 attempts (view:start) Retry');
});

test('restoring, a page not live yet and a dead probe keep waiting', () => {
  assert.deepEqual(verdict({ ok: true, value: 'restoring' }), { done: false, state: 'restoring' });
  assert.deepEqual(verdict({ ok: false, err: 'view is not live' }), { done: false, state: 'no page (view is not live)' });
  assert.deepEqual(verdict(undefined), { done: false, state: 'no page' });
});
