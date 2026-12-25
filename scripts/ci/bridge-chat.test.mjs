import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { inChat, runChat } from '../bridge-chat.mjs';
import { requestProbe } from '../probe-client.mjs';

const state = { activeTabId: 'a', boundTabId: 'a', promptReady: true, entryCount: 3 };

test('send and stop require the requested tab to be active, bound and ready for that operation', () => {
  for (const patch of [{ activeTabId: 'b' }, { boundTabId: 'b' }, { settling: true }]) {
    for (const action of ['send', 'stop', 'entries']) {
      assert.throws(() => inChat({ state: () => ({ ...state, ...patch }) }, action, 'a', 'text'), /not active/);
    }
  }
  for (const patch of [{ busy: true }, { queued: 1 }, { promptReady: false }]) {
    assert.throws(() => inChat({ state: () => ({ ...state, ...patch }) }, 'send', 'a', 'text'), /not ready/);
  }
  assert.throws(() => inChat({ state: () => state }, 'stop', 'a'), /No active/);
  assert.throws(() => inChat({ state: () => state }, 'send', 'a', '  '), /Empty/);
});

test('model change targets the active idle chat and only acknowledges the request', () => {
  const calls = [];
  const cmd = { state: () => state, raw: (...args) => calls.push(args) };
  const choice = { engine: 'codex', model: 'gpt-6.3-astra' };
  assert.throws(() => inChat(cmd, 'model', 'b', choice), /not active/);
  assert.deepEqual(inChat(cmd, 'model', 'a', choice), { requestedTab: 'a', ...choice });
  assert.deepEqual(calls, [['changeModel', 'a', choice.model, choice.engine]]);
  const modern = { ...cmd, changeModel: (...args) => calls.push(args) };
  inChat(modern, 'model', 'a', choice);
  assert.deepEqual(calls.slice(1), [['a', choice.model, choice.engine]]);
  assert.throws(() => inChat({ ...modern, state: () => ({ ...state, queued: 1 }) }, 'model', 'a', choice), /not ready/);
  assert.equal(calls.length, 2);
});

test('reconnect tolerates disconnected busy state and never restarts an active chat', () => {
  const calls = [];
  const tab = { id: 'a', status: 'disconnected' };
  const cmd = { state: () => ({ ...state, busy: true, promptReady: false }),
    tabs: () => [tab], raw: (...args) => calls.push(args) };
  assert.throws(() => inChat(cmd, 'reconnect', 'b'), /not active/);
  inChat(cmd, 'reconnect', 'a');
  for (const status of ['connected', 'connecting']) {
    tab.status = status;
    assert.throws(() => inChat(cmd, 'reconnect', 'a'), /disconnected/);
  }
  assert.deepEqual(calls, [['reconnectTab', 'a']]);
});

test('switch observes only its own restart and waits for the same active chat', async () => {
  let listener, history, sent = 0, removed = 0, reply, active = 'a';
  const choice = { engine: 'codex', model: 'gpt-6.3-astra' };
  const bridgeCmd = {
    state: () => state,
    raw(method, cb) {
      if (method === 'listTabs') return [{ id: 'a', engine: 'claude' }];
      if (method === 'onJsonlStatus') {
        history = cb;
        return () => { history = undefined; };
      }
      assert.equal(method, 'onSessionRestarted');
      listener = cb;
      return () => { removed++; listener = undefined; };
    },
    changeModel(id, model, engine) {
      sent++;
      assert.deepEqual([id, model, engine], ['a', choice.model, choice.engine]);
      listener('other', { inPlace: true, engineNotice: 'unrelated' });
      listener('a', { inPlace: true, model: 'previous' });
      listener('a', { engine: 'claude', sessionId: 'late-start' });
      listener('a', reply);
    },
    async waitForIdle(opts, id) {
      assert.equal(id, 'a');
      assert.ok(opts.stableMs > 0 && opts.timeoutMs <= 30000);
      return { ...state, entryCount: 4 };
    },
    async waitFor(check) {
      if (active === 'a') assert.equal(check(state), false);
      history('a', { compacted: true });
      history('b', { replayComplete: true });
      if (active === 'a') assert.equal(check(state), false);
      history('a', { replayComplete: true });
      assert.equal(check({ ...state, settling: true }), false);
      assert.equal(check({ ...state, queued: 1 }), false);
      assert.equal(check({ ...state, activeTabId: active }), true);
      return state;
    },
  };
  const probe = async req => {
    const value = await runInNewContext(req.expr, { window: { bridgeCmd }, performance, setTimeout, clearTimeout });
    return { ok: true, value };
  };
  const run = () => runChat('switch', 'a', choice, probe);
  await assert.rejects(runChat('switch', 'a', { ...choice, engine: 'claude' }, probe), /Already on/);
  reply = { ...choice, sessionId: 'private', engineSwitch: { totalMs: 12 } };
  const result = await run();
  assert.equal(result.firstEntries, 3);
  assert.equal(result.entries, 4);
  assert.ok(result.stableMs >= result.readyMs);
  assert.equal(result.server.totalMs, 12);
  assert.equal(result.engine, 'codex');
  assert.ok(result.sourceStartedMs >= 0 && result.sourceStartedMs <= result.restartMs);
  assert.ok(result.readyMs >= result.restartMs);
  assert.ok(!JSON.stringify(result).includes('private'));
  active = 'b';
  await assert.rejects(run(), /Active chat changed/);
  reply = { engine: 'antigravity', sessionId: 'other' };
  await assert.rejects(run(), /Unexpected engine/);
  reply = { inPlace: true, engineNotice: 'private' };
  await assert.rejects(run(), /switch refused/);
  assert.equal(sent, 4);
  assert.equal(removed, 4);
  assert.equal(history, undefined);
});

test('switch waits out late replay before dispatch without following a different tab', async () => {
  let view, next, sent = 0, waits = 0;
  const bridgeCmd = {
    state: () => view,
    raw(method) {
      if (method === 'listTabs') return [{ id: 'a', engine: 'claude' }];
      return () => {};
    },
    async waitFor(check) {
      waits++;
      assert.equal(check(view), false);
      view = next;
      assert.equal(check(view), true);
    },
    changeModel() { sent++; throw new Error('dispatch observed'); },
  };
  const probe = async req => ({ ok: true, value: await runInNewContext(req.expr, {
    window: { bridgeCmd }, performance, setTimeout, clearTimeout,
  }) });
  const run = () => runChat('switch', 'a', { engine: 'codex', model: 'astra' }, probe);
  view = { ...state, settling: true };
  next = state;
  await assert.rejects(run(), /dispatch observed/);
  view = { ...state, settling: true };
  next = { ...state, activeTabId: 'other' };
  await assert.rejects(run(), /Active chat changed/);
  assert.deepEqual([sent, waits], [1, 2]);
});

test('message text stays data and a lost response never repeats a send', async () => {
  const text = '" ); throw Error("unexpected") //\nПривет 💬';
  const calls = [];
  const bridgeCmd = { state: () => state, send: (...args) => calls.push(args) };
  await assert.rejects(runChat('send', 'a', text, async req => {
    assert.equal(req.id, 'claudeBridgeChat');
    runInNewContext(req.expr, { window: { bridgeCmd } });
    return { ok: false, err: 'reply lost' };
  }), /reply lost/);
  assert.deepEqual(calls, [[text, 'a']]);
});

test('native selection uses the shell activation event and omits private session fields', async () => {
  const requests = [];
  const probe = async req => {
    requests.push(req);
    return { ok: true, result: { sessions: [{ id: 'b', name: 'private', open: true }], activeSessionId: 'a' } };
  };
  const list = await runChat('sessions', undefined, undefined, probe);
  assert.equal(JSON.stringify(list).includes('private'), false);
  await assert.rejects(runChat('activate', 'missing', undefined, probe), /Unknown session/);
  await runChat('activate', 'b', undefined, probe);
  assert.deepEqual(requests.filter(req => req.cmd === 'emit'), [{ cmd: 'emit', kind: 'activateSession', id: 'b' }]);
});

test('ready tolerates cold startup and reports the tab that actually became ready', async () => {
  const replies = [
    { ok: false, err: 'connect ECONNREFUSED 127.0.0.1:9333' },
    { ok: false, err: 'view is not live' },
    { ok: true, value: null },
    { ok: true, value: { ...state, activeTabId: null, boundTabId: null } },
    { ok: true, value: { ...state, promptReady: false } },
    { ok: true, value: { ...state, activeTabId: 'b', boundTabId: 'b' } },
  ];
  const result = await runChat('ready', undefined, undefined, async req => {
    assert.equal(req.cmd, 'wveval');
    assert.equal(runInNewContext(req.expr, { window: {} }), null);
    return replies.shift();
  });
  assert.equal(replies.length, 0);
  assert.equal(result.tabId, 'b');
  assert.equal(result.boundMs, result.readyMs);
});

test('polls send a small status query and timeout reports only the stalled phase', async t => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const bridgeCmd = { state: () => ({ ...state, replayPct: 0, settling: true, title: 'private' }) };
  await assert.rejects(runChat('wait', 'a', undefined, async req => {
    assert.ok(req.expr.length < 64);
    elapsed = 30001;
    return { ok: true, value: runInNewContext(req.expr, { window: { bridgeCmd } }) };
  }), { message: 'Target tab did not become ready within 30 seconds (waiting for history replay)' });
});

test('ready distinguishes an offline retry from a slow history bind', async t => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  await assert.rejects(runChat('ready', undefined, undefined, async () => {
    elapsed = 30001;
    return { ok: true, value: { ...state, boundTabId: null, settling: true, retryAttempt: 430 } };
  }), /waiting for Bridge reconnect/);
});

test('tabs sample the active binding once after the list resolves', async () => {
  let count = 0;
  const rows = await inChat({
    raw: async () => [{ id: 'a' }, { id: 'b' }],
    state: () => { count++; return state; },
  }, 'tabs');
  assert.deepEqual(rows.map(row => row.active), [true, false]);
  assert.equal(count, 1);
});

test('ready propagates probe authorization errors immediately', async () => {
  let count = 0;
  await assert.rejects(runChat('ready', undefined, undefined, async () => {
    assert.equal(++count, 1);
    return { ok: false, err: 'unauthorized' };
  }), /unauthorized/);
});

test('readiness excludes the previous binding and replay', async () => {
  const replies = [{ ...state, boundTabId: 'b' }, { ...state, settling: true }, state];
  const result = await runChat('wait', 'a', undefined, async () => ({ ok: true, value: replies.shift() }));
  assert.equal(replies.length, 0);
  assert.equal(result.entries, 3);
  assert.ok(result.readyMs >= result.settledMs && result.settledMs >= result.boundMs);
});

test('loopback handles split UTF-8, timeout and disconnect without a reply', async t => {
  const server = createServer(socket => {
    socket.once('data', data => {
      const req = JSON.parse(data.toString());
      assert.equal(req.token, 'fixture');
      if (req.cmd === 'disconnect') return socket.end();
      if (req.cmd === 'hang') return;
      const bytes = Buffer.from('{"ok":true,"value":"💬"}\n');
      const split = bytes.indexOf(0xf0) + 1;
      socket.write(bytes.subarray(0, split));
      setImmediate(() => socket.end(bytes.subarray(split)));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const options = { port: server.address().port, token: 'fixture' };
  assert.equal((await requestProbe({ cmd: 'text' }, options)).value, '💬');
  assert.match((await requestProbe({ cmd: 'disconnect' }, options)).err, /disconnected/);
  assert.match((await requestProbe({ cmd: 'hang' }, { ...options, timeoutMs: 150 })).err, /timeout/);
});
