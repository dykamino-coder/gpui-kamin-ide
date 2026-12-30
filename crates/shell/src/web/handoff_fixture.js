// Test peer for the Rust handoff receiver: execute the actual bootstrap and shim.
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
(async () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const requests = [], window = { addEventListener() {} };
  const context = { window, document: { readyState: 'complete', addEventListener() {} }, TextEncoder,
    AbortController, console, setTimeout, clearTimeout,
    fetch: (url, request) => {
      const body = JSON.parse(request.body);
      if (body.__kaminReady) return Promise.resolve({ ok: true });
      requests.push({ url, body });
      // Keep the first state POST unresolved throughout teardown.
      return new Promise(() => {});
    } };
  runInNewContext(input.bootstrap.replaceAll(/<\/?script>/g, ''), context);
  runInNewContext(input.transport.replaceAll('__VIEW__', JSON.stringify(input.id))
    .replaceAll('__STATE_LIMIT__', '1048576').replaceAll(/<\/?script>/g, ''), context);
  const api = window.acquireVsCodeApi();
  if (input.teardown) {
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
