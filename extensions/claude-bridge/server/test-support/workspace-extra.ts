import type WebSocket from 'ws'
import type { PtySession } from '../src/core/types/pty'
import type { Call } from './workspace-tools'

interface Fixture {
  home: string
  project: string
  session: PtySession
  socket: WebSocket
  post: (method: string, params: unknown, id?: number) => Promise<Response>
  call: Call
}

export async function verifyExtraTools({ home, project, session, socket, post, call }: Fixture) {
  if (process.env.BRIDGE_WORKSPACE_IO === '1') {
    const { verifyWorkspaceIo } = await import('./workspace-io')
    await verifyWorkspaceIo(project, home, call, post)
  }
  if (process.env.BRIDGE_WORKSPACE_TOOLS === '1') {
    const { verifyWorkspaceTools } = await import('./workspace-tools')
    await verifyWorkspaceTools(project, call)
  }
  if (process.env.BRIDGE_WORKSPACE_SHELLS === '1') {
    const { verifyWorkspaceShells } = await import('./workspace-tools')
    await verifyWorkspaceShells(call)
  }
  if (process.env.BRIDGE_WORKSPACE_CATALOG === '1') {
    const { verifyCatalog } = await import('./workspace-catalog')
    await verifyCatalog(home, session, post, call)
  }
  if (process.env.BRIDGE_WORKSPACE_UI === '1') {
    const { verifyWorkspaceUi } = await import('./workspace-ui')
    await verifyWorkspaceUi(session, socket, call, post)
  }
}
