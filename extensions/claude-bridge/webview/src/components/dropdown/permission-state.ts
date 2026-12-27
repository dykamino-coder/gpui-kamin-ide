import { useComputed } from "@preact/signals";
import type { TabInfo } from "@kamin/bridge-contracts/types";
import { getJsonlEntries } from "../../signals/jsonl";
import { engineInfo } from "../../signals/agent";
import { activeTabId, tabs } from "../../signals/tabs";
import {
  DEFAULT_WORKSPACE_PERMISSION,
  PERMISSION_OPTIONS,
  effectivePermission,
  workspacePermission,
  type ChatPermissionPolicy,
} from "@kamin/bridge-contracts/permission-policy";

export type PermissionDisplayPolicy = ChatPermissionPolicy | "auto";

export const permissionOptions = [
  ...PERMISSION_OPTIONS,
  {
    value: "auto",
    icon: "fa-wand-magic-sparkles",
    name: "Auto",
    description: "Automatic permissions selected in the native Console.",
  },
] as const;

/** What each choice means in the Bridge tools group, which changes only
 *  Bridge's approvals: the shared descriptions speak of both layers. */
export const BRIDGE_TOOLS_DESCRIPTIONS: Record<ChatPermissionPolicy, string> = {
  ask: "Ask before Bridge tools that need approval.",
  readOnly: "Bridge tools only read. Block their edits and commands.",
  acceptEdits:
    "Allow file edits by Bridge tools. Ask before their commands that need approval.",
  dontAsk: "Deny Bridge tools that would require approval.",
  bypassPermissions: "Run Bridge tools without Bridge approval questions.",
};

/** The Bridge tools hint for this engine: true for every engine, and an
 *  engine that runs all its tools through Bridge says so. */
export function bridgeToolsHint(
  policyName: string,
  engine: { name: string; workspacePermissionsFollowMode?: boolean },
): string {
  const scope = engine.workspacePermissionsFollowMode
    ? ` ${engine.name} runs all of its tools through Bridge, so this applies to all of them.`
    : "";
  return `Bridge policy: ${policyName}. Applies to Bridge tools; the Console (CLI) choice stays as it is.${scope}`;
}

const SHORT_NAMES: Record<PermissionDisplayPolicy, string> = {
  ask: "Manual",
  readOnly: "Plan",
  acceptEdits: "Accept edits",
  dontAsk: "Deny",
  bypassPermissions: "Bypass",
  auto: "Auto",
};

/** History belongs to the current engine and conversation, never a switched chat. */
function lastReportedMode(
  tabId: string,
  engine: string,
  conversation?: string,
): string | undefined {
  const entries = getJsonlEntries(tabId);
  if (!conversation) return;
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i] as
      | {
          type?: string;
          mode?: string;
          permissionMode?: string;
          engine?: string;
          sessionId?: string;
          isSidechain?: boolean;
        }
      | undefined;
    if (
      !row ||
      (row.engine !== undefined && row.engine !== engine) ||
      row.isSidechain ||
      row.sessionId !== conversation
    )
      continue;
    const mode =
      row.permissionMode ??
      (row.type === "permission-mode" || row.type === "mode"
        ? row.mode
        : undefined);
    if (mode) return mode;
  }
}

/** Applied Bridge tools (workspace) permission policy for the tab. */
export function bridgeToolsTabPermission(
  tab: TabInfo | undefined,
): ChatPermissionPolicy {
  const applied = tab?.workspacePermission ?? DEFAULT_WORKSPACE_PERMISSION;
  // An old chat nobody chose a permission in sleeps until its first message.
  // Its tools take the mode its engine starts in: the last one it reported.
  if (
    !tab ||
    tab.permissionSelection ||
    tab.claudePermissions?.selected ||
    applied !== DEFAULT_WORKSPACE_PERMISSION
  )
    return applied;
  const info = engineInfo(tab.engine);
  if (info.modes !== "session") return applied;
  const last = lastReportedMode(tab.id, info.id, tab.conversationId);
  // Neither is a choice of Bridge's tools (tab-permission-events.ts).
  if (last === "plan" || last === "auto") return applied;
  if (info.workspacePermissionsFollowMode && last === "default") return applied;
  return workspacePermission(last) ?? applied;
}

/** Applied Console (CLI) permission policy for the tab. */
export function consoleTabPermission(
  tab: TabInfo | undefined,
): PermissionDisplayPolicy {
  const info = engineInfo(tab?.engine);
  const workspace = bridgeToolsTabPermission(tab);
  const enginePolicy = tab?.permissionSelection?.engine ?? workspace;
  if (info.modes !== "session") return enginePolicy;
  const native =
    tab?.claudePermissions?.selected ??
    (tab ? lastReportedMode(tab.id, info.id, tab.conversationId) : undefined);
  if (!native || (info.workspacePermissionsFollowMode && native === "default"))
    return enginePolicy;
  if (native === "auto") return "auto";
  return workspacePermission(native) ?? enginePolicy;
}

/** Effective combined engine + Bridge policy (used for the trigger icon). */
export function effectiveTabPermission(
  tab: TabInfo | undefined,
): PermissionDisplayPolicy {
  const info = engineInfo(tab?.engine);
  const native =
    info.modes === "session"
      ? (tab?.claudePermissions?.selected ??
        (tab
          ? lastReportedMode(tab.id, info.id, tab.conversationId)
          : undefined))
      : undefined;
  return effectivePermission(
    bridgeToolsTabPermission(tab),
    native,
    !!info.workspacePermissionsFollowMode,
  );
}

/** Short name for compact places (trigger with two values, menu rows). */
export function permissionShortName(policy: PermissionDisplayPolicy): string {
  return SHORT_NAMES[policy];
}

export function permissionOptionFor(policy: PermissionDisplayPolicy) {
  return permissionOptions.find((option) => option.value === policy)!;
}

/** Single-trigger label: one full name when Console and Bridge tools match,
 *  or both concise names when they differ. */
export function permissionTriggerLabel(
  consolePolicy: PermissionDisplayPolicy,
  toolsPolicy: ChatPermissionPolicy,
  pending?: ChatPermissionPolicy,
): string {
  const now =
    consolePolicy === toolsPolicy
      ? permissionOptionFor(consolePolicy).name
      : `${SHORT_NAMES[consolePolicy]} · Tools: ${SHORT_NAMES[toolsPolicy]}`;
  // A Console choice the engine has not run yet: what runs, and what waits.
  return pending ? `${now} · ${SHORT_NAMES[pending]} pending` : now;
}

/** The Console choice waiting for its engine (TabInfo.permissionPending). */
export function pendingTabPermission(
  tab: TabInfo | undefined,
): ChatPermissionPolicy | undefined {
  return tab?.permissionPending ? tab.permissionSelection?.workspace : undefined;
}

/** The policy of the chat on screen. It is read from the rows of that chat, so
 *  a new row draws the reader only when the answer changed. */
export function useTabPolicy<T extends PermissionDisplayPolicy>(
  policy: (tab: TabInfo | undefined) => T,
): T {
  return useComputed(() =>
    policy(tabs.value.find((tab) => tab.id === activeTabId.value)),
  ).value;
}

/** A shortcut uses the same Console selection as the permission menu. */
export function togglePlanPermission(tab: TabInfo): ChatPermissionPolicy {
  const current = pendingTabPermission(tab) ?? consoleTabPermission(tab);
  if (current !== "readOnly") return "readOnly";
  const before = tab.permissionSelection?.beforePlan?.workspace;
  return before && before !== "readOnly" ? before : DEFAULT_WORKSPACE_PERMISSION;
}
