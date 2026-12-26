import { z } from 'zod'
import { operation as op, type Contract } from './contract'
import * as s from './schemas'

export const conversationContracts: Contract[] = [
  op(
    'PUT',
    '/api/conversations/:conversationId/title',
    'Save the native IDE conversation name',
    z.union([s.ok, z.object({ error: s.str })]),
    {
      tag: 'Conversations',
      security: ['apiBearer'],
      statuses: [200, 400, 401, 404, 413],
      body: z.object({ title: s.str.min(1).max(256) }),
    },
  ),
  op(
    'DELETE',
    '/api/conversations/:conversationId',
    'Delete a conversation and all its data',
    z.union([
      s.ok.extend({ skipped: z.number().int().positive().optional() }),
      z.object({ error: s.str, code: z.enum(['unauthorized', 'not-found', 'active', 'engine', 'server']) }),
    ]),
    {
      tag: 'Conversations',
      security: ['apiBearer'],
      statuses: [200, 401, 404, 409, 500, 503],
      description:
        "Deletes a conversation of the caller's API token with every engine's native copy, transcripts, backups and selections. A failed deletion leaves the conversation findable and its repeat finishes it. 401 `unauthorized`: no known API token. 404 `not-found`: nothing of this conversation is left in the token's namespace. 409 `active`: the conversation is open in a chat (a chat being ended is waited for) or being opened or deleted; close it and repeat. 503 `engine`: an engine kept its own copy; repeat later. 500 `server`: a server fault, detail in the server log; repeat.",
    },
  ),
]
