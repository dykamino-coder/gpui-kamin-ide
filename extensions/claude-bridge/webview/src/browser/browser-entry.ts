import '../lib/page-ending' // its listener comes before the one that closes the connection
import { h, render } from 'preact'
import { Mark } from '../components/common/Mark'
import { workspaceOnline } from '../signals/connection'
import { workspaceLink } from '../signals/lost-link'
import { installBrowserApi } from '../lib/webview-api'
import { createBrowserSocket, type ConnectionState } from './browser-socket'
import { sessionStorageIdentity } from '@kamin/bridge-browser-client/file-view'
import { hostAddresses } from '@kamin/bridge-browser-client/address'
import { watchReturn, type ReturnWatch } from '@kamin/bridge-browser-client/return-watch'
import './browser.css'
import field from '@kamin/bridge-ui/Field.module.css'
import { showSavedTheme } from './page-theme'
import { installBrowserEffects } from './browser-effects'
import { installPreviewPanel } from './preview-panel'
import { BridgeServerSilent, workspaceHttp, type WorkspaceLogin } from '@kamin/bridge-browser-client/workspace-http'

showSavedTheme()
render(h(Mark, { size: 40, id: 'gate-mark' }), document.getElementById('workspace-mark')!)
const workspace = workspaceHttp()
const RETRY_MS = 5000
const NOT_SIGNED_IN: Record<Exclude<WorkspaceLogin, 'signed-in'>, string> = {
  refused: 'Sign-in failed.',
  throttled: 'Too many attempts. Try again later.',
  unavailable: 'The KBridge server does not answer, so the token was not checked. Try again.',
}

// Authentication precedes importing the shared renderer: module initialization
// reads the API and starts version requests. No token enters renderer state.
const root = document.getElementById('root')!
const gate = document.getElementById('workspace-gate')!
const message = document.getElementById('workspace-status')!
const form = document.getElementById('workspace-login') as HTMLFormElement
const token = document.getElementById('workspace-token') as HTMLInputElement
const submit = form.querySelector('button')!
token.classList.add(field.input)
form.querySelector('label')?.classList.add(field.label)
let transport: ReturnType<typeof createBrowserSocket> | undefined
let returning: ReturnWatch | undefined
let mounting = false
let mounted = false
let renderer: typeof import('./browser-renderer') | undefined
let disposePreview: (() => void) | undefined

function mountWhenReady(): void {
  if (!workspaceOnline.peek() || !renderer) return
  if (!mounted) {
    renderer.mount(root, signOut)
    mounted = true
  }
  unlock()
}

function locked(text: string, login = false): void {
  root.setAttribute('inert', '')
  root.setAttribute('aria-hidden', 'true')
  gate.hidden = false
  message.textContent = text
  form.hidden = !login
}

function session(): Promise<boolean> {
  return workspace.signedIn()
}

function connection(state: ConnectionState): void {
  if (state === 'connected') {
    if (!mounting) {
      mounting = true
      void import('./browser-renderer').then(module => {
        renderer = module
        mountWhenReady()
      }).catch(() => {
        transport?.dispose()
        transport = undefined
        locked('Workspace could not start. Reload to try again.')
      })
    } else mountWhenReady()
  } else if (state === 'authentication-required') {
    transport?.dispose()
    transport = undefined
    locked('Session ended. Sign in again.', true)
  } else if (state === 'closed') {
    locked('Workspace connection stopped. Reload to try again.')
  } else if (!mounted) {
    // An open workspace stays: it can be read and written in, and says itself that
    // it has no connection (signals/lost-link.ts).
    locked(state === 'connecting' ? 'Connecting to workspace…' : 'Connection lost. Reconnecting…')
  }
}

/** A failed upgrade has no readable status code, so the HTTP session says both
 *  whether the host is back and whether the person is still signed in: expired
 *  credentials do not leave a perpetual reconnect screen. */
async function answers(): Promise<boolean> {
  const valid = await session()
  if (!valid && !workspaceOnline.peek()) {
    returning?.dispose()
    transport?.dispose()
    transport = undefined
    locked('Sign in to the workspace.', true)
  }
  return valid
}

workspaceOnline.value = false
function unlock(): void {
  if (!workspaceOnline.peek()) return
  root.removeAttribute('inert')
  root.removeAttribute('aria-hidden')
  gate.hidden = true
}

function start(): void {
  const url = hostAddresses().ws('/bridge')
  const socket = createBrowserSocket({
    url: url.href, submissionStorage: () => window.localStorage, fileViewIdentity: sessionStorageIdentity(url),
    async admission(tab, id, address) {
      const { invShown } = await import('../lib/bridge-transport')
      const reply = await invShown('submission:draft', tab, id, 'admission', address)
      if (reply && typeof reply === 'object' && 'admitted' in reply && typeof reply.admitted === 'boolean')
        return reply.admitted
    },
    async hasSubmission(tab, id) {
      return (await window.kaminBridge.submissionDraft(tab, id)) !== null
    },
    cancelNotice(tab, message) {
      void import('../signals/draft-notices').then(({ setDraftNotice }) => setDraftNotice(tab, message))
    },
    async returnSubmission(args, orphan, cwd, order, selection) {
      if (!renderer || !mounted) throw new Error('Workspace is still opening')
      const { returnSubmission } = await import('./drafts')
      await returnSubmission(args, orphan, cwd, order, selection)
    },
    onState(state) {
      workspaceOnline.value = state === 'connected'
      workspaceLink(workspaceOnline.peek() ? 'open' : 'closed')
      returning?.state(state)
      connection(state)
    },
    onSilent(silent) {
      workspaceLink(silent ? 'silent' : 'open')
      returning?.silent(silent)
    },
    onWireRefused(refusal) {
      // This page and the workspace host do not speak one wire: say which to update.
      locked(refusal.message)
    },
  })
  transport = socket
  returning = watchReturn({ answers, connect: socket.connect, check: socket.check })
  installBrowserApi(socket)
  installBrowserEffects(socket)
  disposePreview = installPreviewPanel(socket)
  socket.connect()
}

form.addEventListener('submit', event => {
  event.preventDefault()
  submit.disabled = true
  // Clear the field immediately. Keep the value only in this request.
  const value = token.value
  token.value = ''
  void workspace.login(value).then(outcome => {
    if (outcome !== 'signed-in') {
      locked(NOT_SIGNED_IN[outcome], true)
      return
    }
    // Fresh module state and document generation after reauthentication.
    location.reload()
  }).catch(() => locked('Workspace unavailable. Try again.', true))
    .finally(() => { submit.disabled = false })
})

function signOut(): void {
  const page = transport
  void workspace.logout().then(() => {
    page?.clearSubmissions()
    transport?.dispose()
    location.reload()
  }).catch(() => locked('Sign-out failed. Reload to try again.'))
}
// A page going into the back/forward cache is hidden, not ended: suspend the one
// transport (its subscriptions and the preview stay) and resume it when the
// browser shows the page again; the renderer reconciles on bridge:reconnected.
// Only a page that is really unloading disposes.
window.addEventListener('pagehide', event => {
  if (event.persisted) { transport?.suspend(); return }
  returning?.dispose()
  disposePreview?.()
  transport?.dispose()
})
window.addEventListener('pageshow', event => {
  if (event.persisted) transport?.resume()
})
function open(): void {
  void session().then(valid => {
    if (valid) start()
    else locked('Sign in to the workspace.', true)
  }).catch(error => {
    locked(error instanceof BridgeServerSilent ? 'The KBridge server does not answer. Trying again…' : 'The workspace does not answer. Trying again…')
    setTimeout(open, RETRY_MS)
  })
}
locked('Checking workspace session…')
open()
