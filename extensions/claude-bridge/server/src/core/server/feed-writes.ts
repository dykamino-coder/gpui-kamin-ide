import type { WebSocket } from 'ws'
import type { FeedSocket } from './dashboard-feed'
import { onSocketWritable, socketWriteCompleted } from '../utils/socket-writes'
import { sendEncodedFrame, type DashboardServerFrame, type EncodedFrame } from '@kamin/bridge-contracts/dashboard-wire'

/** Watch actual transport progress and release the caller's state on close. */
export function watchFeedWritable(ws: FeedSocket, listener: () => void): () => void {
  const socket = ws as WebSocket
  const stopWrites = onSocketWritable(socket, listener)
  const closed = () => {
    stop()
    listener()
  }
  const stop = () => {
    stopWrites()
    socket.off?.('close', closed)
  }
  socket.once?.('close', closed)
  return stop
}

export function sendFeed(ws: FeedSocket, json: EncodedFrame<DashboardServerFrame>): void {
  sendEncodedFrame(ws, json, socketWriteCompleted(ws as WebSocket))
}
