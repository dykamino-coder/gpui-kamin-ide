import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { errorText, ownErrors } from '../../../lib/own-errors'

export interface FileText {
  /** Undefined until it is read; then the last one that was. */
  text: string | undefined
  /** Why it could not be read just now. */
  failed: string | null
  retry: () => void
}

/** The text of the skill or agent file at `path`. When the person comes back to
 *  it, the text they saw is there at once, and the file is read again. */
export function useFileText(path: string): FileText {
  const bridge = useBridge()
  const read = useRef(new Map<string, string>())
  const [answer, setAnswer] = useState<{ path: string; failed: string | null }>()
  const [attempt, setAttempt] = useState(0)
  const text = read.current.get(path)

  useEffect(() => {
    let current = true
    setAnswer(undefined)
    ownErrors(bridge).readSkill(path).then(
      (content) => {
        // One that comes after the person left may be older than what is known.
        if (content !== null && (current || !read.current.has(path))) read.current.set(path, content)
        if (current) setAnswer({ path, failed: content === null ? 'the file is no longer there' : null })
      },
      (error) => { if (current) setAnswer({ path, failed: errorText(error) }) },
    )
    return () => { current = false }
  }, [path, bridge, attempt])

  return {
    text,
    failed: answer?.path === path ? answer.failed : null,
    retry: () => setAttempt((n) => n + 1),
  }
}
