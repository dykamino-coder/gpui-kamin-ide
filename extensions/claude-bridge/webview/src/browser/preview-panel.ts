// Only the panel chrome lives here. The host owns mount/props and dev-server
// availability and pushes `workspace:preview-state` over /bridge; the shared
// preview view (browser-client) follows it and renders the remote.
import { bindDivider } from './divider'
import { domButton } from '@kamin/bridge-ui/button'
import type { HostPort } from '@kamin/bridge-browser-client/socket'
import type { PreviewState } from '@kamin/bridge-browser-client/types'
import { createPreviewView } from '@kamin/bridge-browser-client/preview/view'
import type { RenderRemote } from '@kamin/bridge-browser-client/preview/renderer'
import { workspaceHttp } from '@kamin/bridge-browser-client/workspace-http'

/** Host event frames from the installed socket; this module must not import the
 * shared transport, which binds to the API only after authentication. */
function previewStates(port: Required<Pick<HostPort, 'onHostMessage'>>) {
  return (listener: (state: PreviewState) => void) => port.onHostMessage(frame => {
    const event = frame as { kind?: unknown; channel?: unknown; args?: unknown[] } | null
    if (event?.kind === 'event' && event.channel === 'workspace:preview-state' && event.args?.[0] && typeof event.args[0] === 'object') {
      listener(event.args[0] as PreviewState)
    }
  })
}

export function installPreviewPanel(port: Required<Pick<HostPort, 'onHostMessage'>>): () => void {
  const chat = document.getElementById('root')!
  const layout = document.createElement('div')
  layout.className = 'workspace-layout'
  chat.before(layout)
  layout.append(chat)
  const separator = document.createElement('div')
  separator.className = 'preview-resize'
  const panel = document.createElement('section')
  panel.className = 'workspace-preview'
  panel.setAttribute('aria-label', 'Preview')
  panel.hidden = separator.hidden = true
  const header = document.createElement('header')
  const title = document.createElement('strong')
  const retry = domButton(document, 'secondary', 'compact')
  retry.textContent = 'Reload preview'
  const close = domButton(document, 'ghost', 'compact')
  close.textContent = 'Close preview'
  header.append(title, retry, close)
  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  const content = document.createElement('div')
  content.className = 'preview-content'
  panel.append(header, status, content)
  layout.append(separator, panel)
  // React and federation load only when a remote is first rendered.
  const render: RenderRemote = async (...args) => (await import('./preview-renderer')).renderRemote(...args)
  const view = createPreviewView({ states: previewStates(port), render, element: content })
  const fail = (error: unknown) => { status.textContent = `Preview: ${error instanceof Error ? error.message : 'Remote failed'}` }
  view.onChange(() => {
    const descriptor = view.descriptor
    panel.hidden = separator.hidden = !descriptor
    if (descriptor) title.textContent = `Preview · ${descriptor.name}`
    status.textContent = view.status === 'mounting' ? 'Loading preview…'
      : view.status === 'unavailable' ? 'Preview dev server is unavailable. The agent can restart it.'
        : view.status === 'error' ? `Preview: ${view.error?.message || 'Remote failed'}` : ''
  })
  retry.onclick = () => view.reload()
  const workspace = workspaceHttp()
  close.onclick = () => { void workspace.unmountPreview().catch(fail) }
  const range = () => {
    const min = 240
    if (panel.hidden) return { min, max: min, value: min }
    const max = Math.max(min, layout.clientWidth - 1106)
    return { min, max, value: Math.max(min, Math.min(max, panel.offsetWidth)) }
  }
  const divider = bindDivider(separator, {
    label: 'Resize Preview', edge: 'left', step: 32,
    show: value => { panel.style.width = value + 'px' },
  }, range())
  const observer = new ResizeObserver(() => {
    if (!panel.hidden && separator.offsetWidth) divider.sync(range())
  })
  observer.observe(layout)
  observer.observe(panel)
  return () => {
    observer.disconnect()
    divider.dispose()
    view.dispose()
  }
}
