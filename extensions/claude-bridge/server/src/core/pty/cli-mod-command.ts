export type Command =
  | { id: number; kind: 'submit' | 'steer'; text: string; submissionId?: string }
  | { id: number; kind: 'abort'; turnId: string }
  | { id: number; kind: 'arm'; submissionId: string }
export type Pending = {
  command: Command
  claimed: boolean
  fallback: () => void
  accepted?: () => void
  progressAt?: number
  waiting?: boolean
}
