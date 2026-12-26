#!/usr/bin/env node
// kamin-probe CLI-клиент (plan/96 §0). JSON-lines по TCP.
// Использование:
//   node scripts/probe.mjs ping
//   node scripts/probe.mjs tree
//   node scripts/probe.mjs '{"cmd":"metric","id":"status-bar"}'
// Порт: KAMIN_PROBE_PORT (default 9333). Токен: KAMIN_PROBE_TOKEN.

import { requestProbe } from './probe-client.mjs';

const arg = process.argv[2];
if (!arg) {
  console.error('usage: probe.mjs <cmd | json-request>');
  process.exit(2);
}
const req = arg.trim().startsWith('{') ? JSON.parse(arg) : { cmd: arg };
const reply = await requestProbe(req);
console.log(JSON.stringify(reply, null, 2));
process.exitCode = reply.ok ? 0 : 1;
