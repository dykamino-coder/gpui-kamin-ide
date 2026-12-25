// The MCP client offers its newest revision once, keeps what the server
// answers when it speaks it, and refuses any other answer with a typed error
// that names both revisions. One stdio fixture server per revision.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MCP_CLIENT_OFFER, MCP_HANDSHAKE_REVISIONS } from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState, TransportContext } from './context'
import { connectStdio } from './stdio'
import { McpRevisionError } from './handshake'

// Answers initialize with ANSWER (or echoes the offer when ANSWER is "echo"),
// records the offer, and lists one tool.
const SERVER = `
const readline = require('node:readline')
const fs = require('node:fs')
const rl = readline.createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    fs.writeFileSync(process.env.OFFER_FILE, JSON.stringify(msg.params))
    const answer = process.env.ANSWER === 'echo' ? msg.params.protocolVersion : process.env.ANSWER
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: answer, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } })
  } else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } })
  else if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
`

const directories: string[] = []
const states: McpServerState[] = []
afterEach(() => {
  for (const state of states.splice(0)) state.process?.kill()
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

function fixture(answer: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-revision-'))
  directories.push(directory)
  const script = path.join(directory, 'server.cjs')
  const offerFile = path.join(directory, 'offer.json')
  fs.writeFileSync(script, SERVER)
  const state = {
    config: { id: 's', name: 'fixture', type: 'stdio', command: process.execPath, args: [script], enabled: true, env: { ANSWER: answer, OFFER_FILE: offerFile } },
    status: 'connecting', tools: [], toolSchemas: new Map(), resources: [], resourceTemplates: [], prompts: [],
    capabilities: {}, pendingRequests: new Map(), nextRequestId: 1, inputBuffer: '', testLog: [],
  } as unknown as McpServerState
  states.push(state)
  const logs: string[] = []
  const ctx = {
    servers: new Map([['s', state]]),
    appendLog: (_id: string, _level: string, msg: string) => logs.push(msg),
    notifyChanged: () => {},
    onToolsChanged: null,
    handleServerMessage: (_id: string, msg: { id: number }) => {
      const pending = state.pendingRequests.get(msg.id)
      state.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext
  const offer = () => JSON.parse(fs.readFileSync(offerFile, 'utf8')) as { protocolVersion: string; capabilities: Record<string, unknown> }
  return { ctx, state, logs, offer }
}

describe('MCP revision negotiation (client)', () => {
  it.each(MCP_HANDSHAKE_REVISIONS)('works with a server that only speaks %s', async (revision) => {
    const { ctx, state, logs, offer } = fixture(revision)
    await connectStdio(ctx, 's')
    expect(offer().protocolVersion).toBe(MCP_CLIENT_OFFER)
    // Only what the client answers: form elicitation, never an unimplemented sampling.
    expect(offer().capabilities).toEqual({ elicitation: {} })
    expect(state.protocolVersion).toBe(revision)
    expect(state.tools).toEqual(['echo'])
    expect(logs.join('\n')).toContain(`protocol ${revision} (offered ${MCP_CLIENT_OFFER})`)
  }, 30_000)

  it('keeps the offer when the server speaks it', async () => {
    const { ctx, state } = fixture('echo')
    await connectStdio(ctx, 's')
    expect(state.protocolVersion).toBe(MCP_CLIENT_OFFER)
  }, 30_000)

  it.each(['2026-07-28', '2099-01-01'])('refuses a server answering %s with a typed error naming both revisions', async (answered) => {
    const { ctx, state, logs } = fixture(answered)
    const error = await connectStdio(ctx, 's').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(McpRevisionError)
    expect((error as McpRevisionError).refusal).toMatchObject({ kind: 'mcp-revision-refused', server: 'fixture', offered: MCP_CLIENT_OFFER, answered })
    expect((error as Error).message).toContain(answered)
    expect((error as Error).message).toContain(MCP_CLIENT_OFFER)
    // Shown and permanent: no reconnect loop against a server that cannot be spoken to.
    expect(state.permanentFailure).toBe((error as Error).message)
    expect(state.revisionRefusal?.answered).toBe(answered)
    expect(state.protocolVersion).toBeUndefined()
    expect(logs.some((line) => line.includes(answered))).toBe(true)
  }, 30_000)
})
