// The console names a re-signing proxy above the terminal when an engine CLI
// prints an untrusted-chain error (x509 / UnknownIssuer / local issuer), once per launch.
import { WebSocket as WS } from 'ws'
import { untrustedChain } from '@kamin/bridge-contracts/tls-trust'
import { sendTerminalFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { trustCause } from '../network/trust-cause'

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g

export function terminalTrustNotice(requestUrl: string | undefined, ws: WS): (output: string) => void {
  const engine = new URL(requestUrl ?? '/', 'http://localhost').searchParams.get('engine') ?? ''
  let tail = ''
  let named = false
  return (output) => {
    if (named) return
    tail = (tail + output.replace(ANSI, '')).slice(-4096)
    if (!untrustedChain(tail)) return
    named = true
    void trustCause(engine, tail).then((text) => {
      if (text && ws.readyState === WS.OPEN) sendTerminalFrame(ws, { type: 'notice', data: text })
    })
  }
}
