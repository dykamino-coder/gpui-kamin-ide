import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { errorText, ownErrors } from '../../../lib/own-errors'

export interface FileText {
  /** Undefined until it is read. */
  text: string | undefined
  /** Why it could not be read. */
  failed: string | null
  retry: () => void
}

/** The text of the skill or agent file at `path`. What was read once is there
 *  at once when the person comes back to it. */
export function useFileText(path: string): FileText {
  const bridge = useBridge()
  const read = useRef(new Map<string, string>())
  const [answer, setAnswer] = useState<{ path: string; failed: string | null }>()
  const [attempt, setAttempt] = useState(0)
  const text = read.current.get(path)

  useEffect(() => {
    if (read.current.has(path)) return
    let current = true
    setAnswer(undefined)
    ownErrors(bridge).readSkill(path).then(
      (content) => {
        if (content !== null) read.current.set(path, content)
        if (current) setAnswer({ path, failed: content === null ? 'the file is no longer there' : null })
      },
      (error) => { if (current) setAnswer({ path, failed: errorText(error) }) },
    )
    return () => { current = false }
  }, [path, bridge, attempt])

  return {
    text,
    failed: text === undefined && answer?.path === path ? answer.failed : null,
    retry: () => setAttempt((n) => n + 1),
  }
}
