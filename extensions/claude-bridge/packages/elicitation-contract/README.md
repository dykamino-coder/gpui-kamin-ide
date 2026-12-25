# @kamin/bridge-elicitation

An MCP server that runs on the user's computer can ask the user a question while
a tool call is in flight (`elicitation/create`). This package is the contract for
taking that question to the Bridge server and the answer back: message shapes,
version, limits and the checks of incoming data. The client and the server import
the same file.

| Direction | Message | Meaning |
|---|---|---|
| server to client | `session:created` with `clientElicitation: 1` | the server speaks version 1 |
| client to server | `client-elicitation:request` | one question, known by its `id` |
| client to server | `client-elicitation:cancel` | the client no longer waits |
| server to client | `client-elicitation:answer` | exactly one for each request |

```ts
import {
  advertisesClientElicitation, clientElicitationAnswer, parseClientElicitationRequest,
} from '@kamin/bridge-elicitation'

// Client: ask through the server only when it speaks this version.
if (!advertisesClientElicitation(created)) return askInOwnDialog(question)

// Server: check what came, then answer it once.
const request = parseClientElicitationRequest(frame)
if ('error' in request) return refuse(request)
send(clientElicitationAnswer(request.id, 'accept', { branch: 'main' }))
```

- A check returns a `Refusal` instead of throwing. Its `id` is set when the
  request can still be answered.
- Unknown extra fields are ignored on both sides. A change that an older peer
  would misread needs a new version.
- A server that also sends `clientElicitationReconnect: true` keeps a request
  marked `reconnect: true` while the same session reconnects. Any other request
  ends with its socket.
- `@kamin/bridge-elicitation/fixtures` holds example messages. The tests of both
  sides read them, so changing a required field breaks both.
