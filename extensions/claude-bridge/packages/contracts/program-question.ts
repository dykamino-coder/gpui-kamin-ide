/** A page names a question. Its full, current contents come from the host in the
 * dialog itself. No commands, HTML or hook declarations cross this channel. */
export interface ProgramQuestion {
  kind: 'source' | 'hooks'
  id: string
  requested: boolean
}
export interface ReviewVersion { hooks: string[]; approved: string[] }
export function reviewKey(review: ReviewVersion): string {
  return JSON.stringify([[...review.hooks].sort(), [...review.approved].sort()])
}
export type QuestionEnd = 'local' | 'answered' | 'dismissed'
export type QuestionReply = { questionEnd: QuestionEnd; ticket: string; left?: number; revision?: string }


export type ProgramFrame =
  | { programQuestion: ProgramQuestion; ticket: string }
  | { programDialog: 'ready' | 'saving' | 'failed' | 'done' | 'later' | 'working' | 'review'; review?: ReviewVersion; height?: number; busy?: boolean; left?: number }
