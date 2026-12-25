// What the host posts to a page.
export interface ReplyFrame {
  kind: 'invoke-reply'
  id: number
  generation?: string
  ok: boolean
  result?: unknown
  error?: unknown
  errorCode?: string
}
export interface EventFrame {
  kind: 'event'
  channel: string
  args?: unknown[]
}
export interface WaitFrame {
  kind: 'invoke-human-wait'
  id: number
  generation: string
  waiting: boolean
}
