import { lstat } from 'node:fs/promises'
import { openTranscript, readWindow } from './line-reader'
import { isRecord } from '@kamin/bridge-contracts/is-record'

interface AgentMetadata {
  agentType?: string
  description?: string
  toolUseId?: string
  pickedEffortModel?: string
}

export interface AgentBinding {
  toolUseId: string
  revision: string
}

// Discovery only needs the call id. Never retain descriptions or partially
// written metadata in a long-lived reader.
export async function readAgentBinding(file: string, previous?: AgentBinding): Promise<AgentBinding | null> {
  try {
    const st = await lstat(file)
    if (!st.isFile() || !st.size || st.size > MAX_BYTES) return null
    const revision = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join('/')
    if (previous?.revision === revision) return previous
    const call = (await readChecked(file, st.size))?.toolUseId
    return call && call.length <= 160 ? { toolUseId: call, revision } : null
  } catch {
    return null
  }
}

const MAX_BYTES = 64 * 1024

/** Metadata is optional while the CLI creates a transcript. Never read more
 * than the checked length, even when the writer extends the file mid-read. */
export async function readSubagentMeta(file: string): Promise<AgentMetadata | null> {
  try {
    const st = await lstat(file)
    return st.isFile() && st.size && st.size <= MAX_BYTES ? await readChecked(file, st.size) : null
  } catch {
    return null
  }
}

async function readChecked(file: string, size: number): Promise<AgentMetadata | null> {
  const fh = await openTranscript(file)
  try {
    const raw = await readWindow(fh, Buffer.allocUnsafe(size), 0)
    const value = JSON.parse(raw.toString('utf8')) as AgentMetadata | null
    if (!isRecord(value)) return null
    return {
      agentType: typeof value.agentType === 'string' ? value.agentType : undefined,
      description: typeof value.description === 'string' ? value.description : undefined,
      toolUseId: typeof value.toolUseId === 'string' ? value.toolUseId : undefined,
      pickedEffortModel: typeof value.pickedEffortModel === 'string' ? value.pickedEffortModel : undefined,
    }
  } finally {
    await fh.close()
  }
}
