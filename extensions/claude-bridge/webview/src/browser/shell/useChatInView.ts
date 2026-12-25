import { useEffect } from 'preact/hooks'
import { sendToWorkspaceHost, vscodeApi } from '../../lib/webview-api'

/** Tells the host whether the person can see the chat in this window: the dock
 *  shows its panel and the browser shows the window. The host announces what a
 *  chat asks only when nobody sees it. A new connection starts as visible, so
 *  it is told again (the snapshot opens every connection). */
export function useChatInView(panelShown: boolean): void {
  useEffect(() => {
    const tell = () => {
      try { sendToWorkspaceHost(vscodeApi, 'workspace:chat-visible', panelShown && document.visibilityState !== 'hidden') }
      catch { /* No connection: the next one is told. */ }
    }
    tell()
    document.addEventListener('visibilitychange', tell)
    const off = vscodeApi.onHostMessage?.((frame) => {
      if ((frame as { channel?: string } | null)?.channel === 'workspace:snapshot-start') tell()
    })
    return () => { document.removeEventListener('visibilitychange', tell); off?.() }
  }, [panelShown])
}
