# @kamin/bridge-agent-journal

One rule: which model a child agent runs on. `childJournalModel(row)` reads it
from an assistant record, or from the metadata the child was launched with. It
returns `undefined` for a row that names no model and for the CLI's placeholders
such as `<synthetic>`.

```ts
import { childJournalModel } from '@kamin/bridge-agent-journal/model'

const model = childJournalModel(JSON.parse(line)) ?? knownModel
```

The server's index of child agents and the Agents panel of the chat page both
use it, so a tile and the server never name different models. It is source only,
has no dependencies and knows no engine by name.
