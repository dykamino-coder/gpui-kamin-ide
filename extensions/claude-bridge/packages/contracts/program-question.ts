/** A page names a question. Its full, current contents come from the host in the
 * dialog itself. No commands, HTML or hook declarations cross this channel. */
export interface ProgramQuestion {
  kind: 'source' | 'hooks'
  id: string
  requested: boolean
}
export type QuestionEnd = 'local' | 'answered' | 'dismissed'
export type QuestionReply = { questionEnd: QuestionEnd; ticket: string; left?: number }
