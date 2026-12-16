// @kamin/bridge-client/node: the Node side of a host. Importing it installs
// the local-disk transcript storage for the host modules (@kamin/bridge-client/host).
import { useTranscriptStorage } from './host/transcript-storage.js'
import { nodeTranscriptStorage } from './node/transcript-storage.js'

useTranscriptStorage(nodeTranscriptStorage)

export { nodeTranscriptStorage }
export { TranscriptFile } from './node/transcript-file.js'