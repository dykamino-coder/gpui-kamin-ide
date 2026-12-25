/** Model facts from a child's journal or its launch metadata, independent of engine. */
export function childJournalModel(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as {
    type?: unknown;
    model?: unknown;
    pickedEffortModel?: unknown;
    message?: { model?: unknown };
  };
  const model =
    row.type === "assistant"
      ? row.message?.model
      : (row.model ?? row.pickedEffortModel);
  return typeof model === "string" && model && !model.startsWith("<")
    ? model.slice(0, 128)
    : undefined;
}
