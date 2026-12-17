import { isFinal } from "@kamin/bridge-submissions";
import type { Submission } from "./submissions";

const SETTLED = 4096;
export const settledIds = new Map<string, Set<string>>();
export function settle(tabId: string, evicted: Submission[]): void {
  let ids = settledIds.get(tabId);
  for (const item of evicted) {
    if (!isFinal(item)) continue;
    if (!ids) settledIds.set(tabId, (ids = new Set()));
    ids.add(item.id);
    if (ids.size > SETTLED) ids.delete(ids.values().next().value!);
  }
}

export const optimisticPrompts = new Map<
  string,
  { tabId: string; ready: boolean; activity: unknown }
>();

export function rememberOptimisticPrompt(
  id: string,
  tabId: string,
  activity: unknown,
  ready: boolean,
): void {
  const inherited = [...optimisticPrompts.values()].some(
    (prompt) =>
      prompt.tabId === tabId && prompt.ready && prompt.activity === activity,
  );
  optimisticPrompts.set(id, { tabId, activity, ready: ready || inherited });
  if (optimisticPrompts.size > 256)
    optimisticPrompts.delete(optimisticPrompts.keys().next().value!);
}
