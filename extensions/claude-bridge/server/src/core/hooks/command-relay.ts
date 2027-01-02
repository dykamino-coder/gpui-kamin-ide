// Building a relay must not initialize session delivery or the hook registry.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { replaceFile } from '../utils/replace-file'
import { BASH_HOME_ENV, BASH_HOME_HEADER } from './hook-environment'

/** Env var the CLI process carries for us. The relay credential travels in
 *  the session's own process environment, never in the command text: the
 *  rewritten declaration is shown in Console, JSONL and the hooks panel, and a
 *  Bearer value interpolated there would be readable in all three. Hook
 *  children inherit the CLI's environment, so the relay still authenticates. */
export const HOOK_RELAY_TOKEN_ENV = 'CLAUDE_BRIDGE_HOOK_TOKEN'

export interface HookRelayOptions {
  /** What the relay prints and exits with when Bridge cannot answer. Default:
   *  nothing on stdout, exit 1 (Claude Code treats it as a non-blocking hook
   *  error). An engine whose CLI reads decisions from stdout names its own. */
  failure?: { stdout: string; exitCode: number }
  /** Read the route's base URL from this env var of the hook process and
   *  append `url` as its path: one relay file then serves every session of a
   *  shared engine home, each process carrying its own session's base. */
  baseUrlEnv?: string
}

export function buildHookCommandRelay(
  url: string,
  context = { event: 'unknown', type: 'command', host: 'local' },
  options: HookRelayOptions = {},
): string {
  return relayProgram(
    {
      context: JSON.stringify({
        event: safeLabel(context.event),
        type: safeLabel(context.type),
        host: safeLabel(context.host),
      }),
      target: options.baseUrlEnv
        ? `String(process.env[${JSON.stringify(options.baseUrlEnv)}]||"")+${JSON.stringify(url)}`
        : JSON.stringify(url),
      bashHome: '',
    },
    options,
  )
}

/** One program for every hook: what differs comes as arguments, see `hookRelayCommand`. */
const sharedRelayProgram = (): string =>
  relayProgram({
    context: '{event:process.argv[3],type:process.argv[4],host:process.argv[5]}',
    target: 'process.argv[2]',
    bashHome: `,...(process.argv[6]==="bash"?{${BASH_HOME_FIELD}}:{})`,
  })

let written: string | undefined

/** The relay as a command of one line. Claude Code prints the command of a hook
 *  that failed in its console and keeps it in the journal at every run, so the
 *  program itself lies in a file. */
export function hookRelayCommand(
  url: string,
  context: { event: string; type: string; host: string },
  bashCondition = false,
): { command: string; args: string[] } {
  const folder = path.join(os.homedir(), '.kamin-bridge')
  const file = path.join(folder, 'claude-hook-relay.cjs')
  if (written !== file || !fs.existsSync(file)) {
    fs.mkdirSync(folder, { recursive: true })
    replaceFile(file, sharedRelayProgram())
    written = file
  }
  const labels = [context.event, context.type, context.host].map(safeLabel)
  return { command: 'node', args: [file, url, ...labels, ...(bashCondition ? ['bash'] : [])] }
}

const safeLabel = (value: string): string => (/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : 'unknown')
const BASH_HOME_FIELD = `${JSON.stringify(BASH_HOME_HEADER)}:process.env[${JSON.stringify(BASH_HOME_ENV)}]||""`

/** `parts`: JavaScript of the relay that names the hook. */
function relayProgram(
  parts: { context: string; target: string; bashHome: string },
  options: HookRelayOptions = {},
): string {
  const failure = options.failure ?? { stdout: '', exitCode: 1 }
  // A process of its own for each call: no connection pool is needed here.
  // fetch has a hidden headersTimeout of 300 seconds, while the dispatcher and
  // the CLI give a hook 600 seconds. The one that runs the hook limits the time.
  return [
    'const emittedAt=Date.now();',
    `const context=${parts.context};`,
    `const fail=m=>{process.stderr.write(m);${failure.stdout ? `process.stdout.write(${JSON.stringify(failure.stdout)});` : ''}process.exitCode=${Number(failure.exitCode) | 0}};`,
    // Exception messages and HTTP bodies can hold a URL, headers and a
    // credential. Only the context and structured reason codes are printed.
    'const diagnostic=e=>{const fields=[];const seen=new Set();',
    'const visit=(v,depth)=>{if(!v||typeof v!=="object"||seen.has(v)||depth>4)return;seen.add(v);',
    'for(const key of ["code","errno"]){const value=v[key];',
    'if(typeof value==="number"&&Number.isFinite(value)||typeof value==="string"&&/^[A-Z][A-Z0-9_]{0,63}$/.test(value))fields.push(key+"="+value)}',
    'visit(v.cause,depth+1);if(Array.isArray(v.errors))for(const item of v.errors.slice(0,4))visit(item,depth+1)};',
    'visit(e,0);return "Bridge hook relay failed "+JSON.stringify(context)+(fields.length?" "+fields.join(" "):" code=UNKNOWN")};',
    'let d="";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data",c=>d+=c);',
    'process.stdin.on("end",async()=>{try{',
    // A shared-home relay serves the processes of Bridge's sessions, each with
    // its session's base. A CLI of that home that is no session (the console
    // of the dashboard) is not Bridge's: its hooks pass as if absent, rather
    // than fail as an unreachable Bridge would (a PreToolUse deny).
    ...(options.baseUrlEnv ? [`if(!process.env[${JSON.stringify(options.baseUrlEnv)}])return;`] : []),
    `const k=process.env[${JSON.stringify(HOOK_RELAY_TOKEN_ENV)}];`,
    'if(!k){fail("Missing hook relay credential");return}',
    'const {request}=require("node:http");',
    `const r=await new Promise((resolve,reject)=>{const q=request(${parts.target},`,
    `{method:"POST",agent:false,headers:{"Content-Type":"application/json","Authorization":"Bearer "+k,"X-Bridge-Hook-Relay":"command","X-Bridge-Hook-Emitted-At":String(emittedAt)${parts.bashHome}}},`,
    's=>{let t="";s.setEncoding("utf8");s.on("data",c=>t+=c);s.on("error",reject);',
    's.on("end",()=>resolve({status:s.statusCode,text:t}))});q.on("error",reject);q.end(d)});',
    'const t=r.text;',
    'if(r.status<200||r.status>=300){fail(diagnostic({code:"HTTP_"+r.status}));return}',
    'let j;try{j=JSON.parse(t)}catch{fail(diagnostic({code:"INVALID_RESPONSE"}));return}',
    'const o=j&&j.result;',
    'if(!o||typeof o!=="object"){fail(diagnostic({code:"MISSING_RESULT"}));return}',
    'if(typeof o.stdout==="string")process.stdout.write(o.stdout);',
    'if(typeof o.stderr==="string")process.stderr.write(o.stderr);',
    'const x=Number(o.exitCode);process.exitCode=Number.isInteger(x)?x:1;',
    '}catch(e){fail(diagnostic(e))}});',
  ].join('')
}
