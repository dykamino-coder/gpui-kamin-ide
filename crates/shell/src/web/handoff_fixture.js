// Test peer for the Rust handoff receiver: execute the actual bootstrap and shim.
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
(async () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const requests = [], window = { addEventListener() {} };
  const context = { window, document: { readyState: 'complete', addEventListener() {} }, TextEncoder,
    AbortController, console, setTimeout, clearTimeout, Event, MessageEvent,
    fetch: (url, request) => {
      const body = JSON.parse(request.body);
      if (body.__kaminReady) return Promise.resolve({ ok: true });
      requests.push({ url, body });
      if (input.resume) return Promise.resolve({ ok: true, text: async () => 'ok' });
      // Keep the first state POST unresolved throughout teardown.
      return new Promise(() => {});
    } };
  runInNewContext(input.bootstrap.replaceAll(/<\/?script>/g, ''), context);
  runInNewContext(input.transport.replaceAll('__VIEW__', JSON.stringify(input.id))
    .replaceAll('__STATE_LIMIT__', '1048576').replaceAll(/<\/?script>/g, ''), context);
  const api = window.acquireVsCodeApi();
  if (input.caret) {
    window.__kaminDisplayed = () => 'b';
    context.CustomEvent = CustomEvent;
    window.dispatchEvent = event => {
      if (event.type !== 'kamin-find-writer') throw new Error(event.type);
      event.detail.line = true;
    };
    window.__kaminTakes(11, 'a');
    window.__kaminTakes(12, 'b');
    delete window.__kaminDisplayed;
    window.__kaminTakes(13, 'b');
    process.stdout.write(JSON.stringify(requests.filter(r => r.body.__kaminTakes).map(r => r.body.line)));
    return;
  }
  if (input.choice) {
    // A blocked ordinary POST must not hold up the visual receipt.
    window.dispatchEvent = () => {};
    const owner = input.id, document = 'child';
    const offer = (sequence, choice) => window.__kaminDeliver([{ owner, document, sequence,
      msg: { channel: 'tab:switched', args: ['tab-A', sequence, 4, { session: 'session-A', choice }] } }]);
    api.setState({text: 'pending'});
    await Promise.resolve();
    offer(1, 27);
    offer(3, 29);
    window.__kaminShown('tab-A', 1, 4);
    window.__kaminShown('tab-B', 3, 4);
    window.__kaminShown('tab-A', 3, 3);
    window.__kaminShown('tab-A', 3, 4);
    window.__kaminShown('tab-A', 3, 4);
    offer(4, 30);
    window.__kaminDeliver([{ owner, document:'replacement', resumeChat:true }]);
    window.__kaminShown('tab-A', 4, 4);
    process.stdout.write(JSON.stringify(requests.filter(r => r.body.__kaminShown).map(r => r.body)));
  } else if (input.resume) {
    const events = [], id = input.id;
    window.dispatchEvent = e => events.push(e.type === 'message' ? e.data : e.type);
    api.postMessage('before');
    const message = '0123456789'.repeat(12) + 'done';
    for (const c of message.slice(0, 57)) api.setState({ text: (api.getState()?.text ?? '') + c });
    window.__kaminDeliver([{owner:id,document:'first',sequence:5,msg:'old'}]);
    window.__kaminDeliver([...input.resume,
      {owner:id,document:'first',sequence:6,msg:'late'},
      {owner:id,document:'second',sequence:1,msg:'new'}]);
    window.__kaminDeliver([...input.resume, {owner:id,document:'second',sequence:1,msg:'duplicate'}]);
    for (const c of message.slice(57)) api.setState({ text: api.getState().text + c });
    api.postMessage(api.getState().text);
    await new Promise(done => setImmediate(done));
    process.stdout.write(JSON.stringify({events, confirmed: requests.find(r => r.body.__kaminResumed)?.body.__kaminResumed, sent:requests.filter(r => r.body.msg).map(r => r.body.msg), serial:requests.filter(r => r.body.msg).map(r => r.body.transportSequence)}));
  } else if (input.checkpoint) {
    api.setState({ text: 'before' });
    await Promise.resolve();
    window.__kaminCheckpoint(19);
    api.setState({ text: 'after cancellation' });
    window.__kaminHandoff(20);
    process.stdout.write(JSON.stringify(requests.filter(r => r.url === '/__handoff').map(r => r.body)));
  } else if (input.teardown) {
    api.setState({ text: 'first outstanding POST' });
    await Promise.resolve();
    api.setState(input.clear ? undefined : { text: 'last character' });
    window.__kaminHandoff(input.token);
    window.__kaminHandoff(input.token + 1);
    window.__kaminHandoff(input.token);
    process.stdout.write(JSON.stringify(requests));
  } else {
    const state = api.getState();
    process.stdout.write(JSON.stringify({ hasState: state !== undefined, state }));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
