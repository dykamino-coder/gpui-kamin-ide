import test from 'node:test';
import assert from 'node:assert/strict';
import { runChat } from '../bridge-chat.mjs';

test('ready separates unresponsive probes from sampled phases without recording chat data', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const state = {activeTabId: 'a', boundTabId: 'a', title: 'private', entryCount: 3};
  const samples = [
    { ...state, settling: true },
    { ...state, mcpLoading: true },
    { ...state },
    { ...state, promptReady: true },
  ];
  const result = await runChat('ready', undefined, undefined, async () => {
    now += samples.length === 1 ? 20000 : 10;
    return { ok: true, value: samples.shift() };
  });
  assert.equal(result.maxProbeMs, 20000);
  assert.equal(result.probeMs, 20030);
  assert.equal(result.readyMs, 20030);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.deepEqual(result.phaseMs, { startup: 0, 'history loading': 0, 'MCP startup': 0, 'engine prompt': 0 });
});

test('wait drops stale timings if the requested tab loses its binding', async () => {
  const state = {activeTabId: 'a', boundTabId: 'a'};
  const replies = [state, { ...state, boundTabId: 'b' }, { ...state, promptReady: true }];
  const result = await runChat('wait', 'a', undefined, async () => ({ ok: true, value: replies.shift() }));
  assert.equal(result.boundMs, result.readyMs);
  assert.equal(result.settledMs, result.readyMs);
  assert.ok(result.phaseMs['tab binding'] > 0);
  assert.ok(result.phaseMs['engine prompt'] > 0);
  assert.equal(Object.values(result.phaseMs).reduce((a,b) => a+b, 0) + result.probeMs, result.readyMs);
});
