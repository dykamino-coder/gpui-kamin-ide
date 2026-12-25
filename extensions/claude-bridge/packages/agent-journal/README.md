# @kamin/bridge-agent-journal

`childJournalModel(row)` for the server: which model a child agent runs on, read
from an assistant record or from the metadata the child was launched with. It
returns `undefined` for a row that names no model and for the CLI's placeholders
such as `<synthetic>`.

The rule itself is `@kamin/bridge-client/transcript`'s, which the Agents panel of
the chat reads too, so a tile and the server never name different models.
