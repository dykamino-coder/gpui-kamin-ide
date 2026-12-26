import { signal } from '@preact/signals'
import type { CommandSnapshot } from '@kamin/bridge-contracts/commands'
export const commandSnapshots = signal<CommandSnapshot[]>([])
export const commandOutput = signal<{ sessionId: string; id: string; output: string } | null>(null)
