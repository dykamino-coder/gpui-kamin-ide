import { createHash } from 'node:crypto'
import { conversationRefs } from '@kamin/bridge-contracts/bridge-log'

export const conversationRef = conversationRefs(createHash)
