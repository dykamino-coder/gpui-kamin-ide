import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ProgramQuestion, QuestionReply } from '@kamin/bridge-contracts/program-question'
import { sendToProgram } from './webview-api'

export const programDialog = globalThis.document?.documentElement.dataset.programDialog

export function tellDialog(programDialog: 'ready' | 'saving' | 'failed' | 'done', data?: { height?: number; busy?: boolean; left?: number }): void {
  sendToProgram({ programDialog, ...data })
}

/** Until the shell declines, keep the local dialog out of the DOM entirely.
 * A page losing its turn while the request is in flight still gets the answer. */
export function useProgramQuestion(question: ProgramQuestion | null, open: boolean, end: (reply: QuestionReply) => void): boolean {
  const key = question && JSON.stringify(question)
  const [fallback, setFallback] = useState<string>()
  const remote = !!key && key !== fallback && document.documentElement.hasAttribute('data-program-questions')
  const receive = useRef(end)
  receive.current = end
  const active = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { setFallback(undefined) }, [key])
  useLayoutEffect(() => {
    if (!remote || !key || !question) return
    const ticket = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const message = ({ data }: MessageEvent<QuestionReply>) => {
      if (data?.ticket !== ticket || !data.questionEnd) return
      window.removeEventListener('message', message)
      active.current = undefined
      if (data.questionEnd === 'local') setFallback(key)
      else receive.current(data)
    }
    window.addEventListener('message', message)
    active.current = ticket
    return () => {
      window.removeEventListener('message', message)
      active.current = undefined
    }
  }, [key, remote])
  useLayoutEffect(() => {
    if (!open || !question || !active.current) return
    // The previous view may have slept through the reply. Asking again on
    // reveal joins the same dialog when it still exists.
    try { sendToProgram({ programQuestion: question, ticket: active.current }) }
    catch { if (key) setFallback(key) }
  }, [open, key, remote])
  return remote
}
