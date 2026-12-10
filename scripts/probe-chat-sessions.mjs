#!/usr/bin/env node
// Did the Claude Bridge chat page load its sessions? A release smoke check over
// the kamin-probe port: it polls the chat page until it shows its sessions,
// shows "Sessions not loaded", or the time runs out. Loaded means a restored
// chat is open (its composer is on the page): run it on a profile with at
// least one saved chat, as a page that has not started yet shows nothing either.
//
//   KAMIN_PROBE_PORT=9333 node scripts/probe-chat-sessions.mjs [--timeout 90]
//
// Prints one line and exits:
//   0  "chat sessions: loaded tabs=<n>"  (n = chats restored by then; more may follow)
//   1  "chat sessions: FAILED <the page's reason>"      ("Sessions not loaded")
//   1  "chat sessions: TIMEOUT <last state> after <s> s" (still restoring / no view)
// Port: KAMIN_PROBE_PORT (default 9333). Token: KAMIN_PROBE_TOKEN.

import net from 'node:net';
import { pathToFileURL } from 'node:url';

/** Evaluated in the chat page: what it shows, as one word and a detail. The
 *  composer appears only once start-up restored the chats and opened one. */
export const PAGE_STATE = `(async()=>{
const text=document.body.innerText;
if(/Sessions not loaded/.test(text)){const a=document.querySelector('[role=alert]');return 'failed '+((a&&a.innerText)||'').replace(/\\s+/g,' ').trim()}
if(/Restoring your session/.test(text))return 'restoring';
if(!document.getElementById('prompt-input'))return 'starting';
const bridge=window.kaminBridge;if(!bridge)return 'starting';
const tabs=await Promise.race([bridge.listTabs(),new Promise(r=>setTimeout(()=>r(null),3000))]);
return tabs?'loaded tabs='+tabs.length:'restoring'})()`;

/** The verdict for one probe reply: done (loaded / failed) or keep waiting. */
export function verdict(reply) {
  if (!reply || reply.ok !== true) return { done: false, state: reply?.err ? `no page (${reply.err})` : 'no page' };
  const value = String(reply.value ?? '');
  if (value.startsWith('loaded')) return { done: true, ok: true, line: `chat sessions: ${value}` };
  if (value.startsWith('failed')) return { done: true, ok: false, line: `chat sessions: FAILED ${value.slice(7)}` };
  return { done: false, state: value || 'no answer' };
}

function ask(port, token) {
  return new Promise((resolve) => {
    const req = { cmd: 'wveval', id: 'claudeBridgeChat', expr: PAGE_STATE };
    if (token) req.token = token;
    let buf = '';
    const sock = net.connect({ host: '127.0.0.1', port }, () => sock.write(JSON.stringify(req) + '\n'));
    const end = (reply) => { sock.destroy(); resolve(reply); };
    sock.setTimeout(10_000, () => end({ ok: false, err: 'probe timeout' }));
    sock.on('error', (e) => end({ ok: false, err: e.message }));
    sock.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try { end(JSON.parse(buf.slice(0, nl))); } catch { end({ ok: false, err: 'bad response' }); }
    });
  });
}

async function main() {
  const at = process.argv.indexOf('--timeout');
  const timeout = at > 0 ? Number(process.argv[at + 1]) : 90;
  const port = Number(process.env.KAMIN_PROBE_PORT ?? 9333);
  const started = Date.now();
  let state = 'no answer';
  while ((Date.now() - started) / 1000 < timeout) {
    const v = verdict(await ask(port, process.env.KAMIN_PROBE_TOKEN));
    if (v.done) {
      console.log(v.line);
      process.exit(v.ok ? 0 : 1);
    }
    state = v.state;
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log(`chat sessions: TIMEOUT ${state} after ${Math.round((Date.now() - started) / 1000)} s`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
