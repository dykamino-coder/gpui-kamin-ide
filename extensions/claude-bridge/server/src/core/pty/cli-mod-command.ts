export type Command =
  | { id: number; kind: 'submit' | 'steer'; text: string; submissionId?: string }
  | { id: number; kind: 'abort'; turnId: string }
  | { id: number; kind: 'arm'; submissionId: string }
export type Pending = {
  command: Command
  claimed: boolean
  replay?: boolean
  fallback: () => void
  accepted?: () => void
  progressAt?: number
  waiting?: boolean
}

/** Submit and steer share the same once-only transport bookkeeping. */
export function promptCommand(
  id: number,
  kind: 'submit' | 'steer',
  text: string,
  fallback: () => void,
  accepted?: () => void,
  submissionId?: string,
): Pending {
  return { command: { id, kind, text, ...(submissionId ? { submissionId } : {}) }, claimed: false, fallback, accepted }
}
