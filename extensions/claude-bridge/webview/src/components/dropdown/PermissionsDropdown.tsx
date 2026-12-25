import type { JSX } from "preact";
import { useComputed } from "@preact/signals";
import { useState } from "preact/hooks";
import styles from "./ModelDropdown.module.css";
import { Dropdown } from "./Dropdown";
import { DropdownTrigger } from "./DropdownTrigger";
import { DropdownOption } from "./DropdownOption";
import { MenuKeys } from "./MenuKeys";
import { submenuInline } from "./SubmenuPanel";
import { PermissionGroupRow } from "./PermissionGroupRow";
import { useBridge } from "../../hooks/useBridge";
import { activeTabId, tabs } from "../../signals/tabs";
import { engineInfo } from "../../signals/agent";
import { canChooseCollaboration } from "@kamin/bridge-contracts/collaboration";
import { PERMISSION_OPTIONS } from "@kamin/bridge-contracts/permission-policy";
import {
  BRIDGE_TOOLS_DESCRIPTIONS,
  bridgeToolsHint,
  bridgeToolsTabPermission,
  consoleTabPermission,
  effectiveTabPermission,
  pendingTabPermission,
  permissionOptionFor,
  permissionOptions,
  permissionShortName,
  permissionTriggerLabel,
} from "./permission-state";

type PermissionGroup = "console" | "bridge-tools";

const shownTab = () => tabs.value.find((t) => t.id === activeTabId.value);

/** The console and Bridge tools each have their own permission options. */
export function PermissionsDropdown(): JSX.Element {
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<PermissionGroup | null>(null);
  const bridge = useBridge();
  const tab = shownTab();
  const info = engineInfo(tab?.engine);
  const target = tab
    ? JSON.stringify([tab.id, tab.engine, tab.sessionId])
    : null;
  const open = target !== null && openedFor === target;
  const native = info.modes === "session" ? tab?.claudePermissions : undefined;
  // Read from the rows of the chat: a new row draws this only with a new answer.
  const consolePolicy = useComputed(() => consoleTabPermission(shownTab())).value;
  const toolsPolicy = useComputed(() => bridgeToolsTabPermission(shownTab())).value;
  const effective = useComputed(() => effectiveTabPermission(shownTab())).value;
  const toolsOption = permissionOptionFor(toolsPolicy);
  const triggerIcon = permissionOptionFor(effective).icon;
  const pendingPolicy = pendingTabPermission(tab);
  const triggerLabel = permissionTriggerLabel(
    consolePolicy,
    toolsPolicy,
    pendingPolicy,
  );
  const collaboration =
    info.modes === "collaboration" ? tab?.codexCollaboration : undefined;
  const inline = submenuInline();

  const close = (): void => {
    setOpenedFor(null);
    setExpanded(null);
  };
  const toggle = (): void => {
    setOpenedFor(open ? null : target);
    setExpanded(null);
  };
  const toggleRow = (group: PermissionGroup): void => {
    setExpanded((prev) => (prev === group ? null : group));
  };

  return (
    <Dropdown
      open={open}
      onToggle={toggle}
      align="left"
      trigger={
        <DropdownTrigger icon={triggerIcon} label={triggerLabel} open={open}
          compactPrefix={!pendingPolicy && consolePolicy === toolsPolicy ? permissionShortName(consolePolicy) : undefined}
        />
      }
    >
      <MenuKeys
        open={open}
        expanded={expanded !== null}
        onExpand={(key) => setExpanded(key as PermissionGroup | null)}
      >
        <div class={styles.groupLabel}>Permissions</div>
        <PermissionGroupRow
          id="console"
          icon="fa-terminal"
          name="Console (CLI)"
          current={permissionShortName(consolePolicy)}
          expanded={expanded === "console"}
          inline={inline}
          onExpand={() => setExpanded("console")}
          onToggle={() => toggleRow("console")}
        >
          <div class={styles.groupLabel}>
            Console (CLI) · engine and Bridge tools
          </div>
          {permissionOptions
            .filter(
              (option) => option.value !== "auto" || consolePolicy === "auto",
            )
            .map((option) => (
              <DropdownOption
                key={option.value}
                icon={option.icon}
                name={option.name}
                description={option.description}
                selected={consolePolicy === option.value}
                disabled={!tab || option.value === "auto"}
                onClick={() => {
                  close();
                  if (tab)
                    bridge.changePermissionMode(
                      tab.id,
                      option.value,
                      tab.sessionId,
                    );
                }}
              />
            ))}
          {(pendingPolicy ||
            (native?.requested && native.requested !== native.selected)) && (
            <div class={styles.notice}>
              Engine permission change pending. The current mode stays selected,
              for the engine and Bridge tools, until the engine applies it.
            </div>
          )}
          {native?.reason && (
            <>
              <div class={styles.notice}>{native.reason}</div>
              <DropdownOption
                icon="fa-rotate-right"
                name="Retry engine permission change"
                description="Retry the saved request. The current mode stays selected until the engine confirms it."
                selected={false}
                disabled={
                  !tab?.permissionSelection?.engine ||
                  tab.status !== "connected"
                }
                onClick={() => {
                  close();
                  if (tab?.permissionSelection?.engine) {
                    bridge.changePermissionMode(
                      tab.id,
                      tab.permissionSelection.engine,
                      tab.sessionId,
                    );
                  }
                }}
              />
            </>
          )}
          {info.consoleModeHint && (
            <DropdownOption
              icon="fa-terminal"
              name="Change mode in Console"
              description={info.consoleModeHint}
              selected={false}
              disabled={!tab || tab.status !== "connected"}
              onClick={() => {
                close();
                if (tab) bridge.openPermissionConsole(tab.id);
              }}
            />
          )}
          {info.modes === "collaboration" && (
            <>
              <div class={styles.groupLabel}>Task mode</div>
              {(["default", "plan"] as const)
                .filter(
                  (mode) =>
                    mode === "default" ||
                    collaboration?.available.includes(mode) ||
                    (collaboration?.selected ?? "default") === mode,
                )
                .map((mode) => (
                  <DropdownOption
                    key={mode}
                    icon={mode === "plan" ? "fa-clipboard-list" : "fa-comment"}
                    name={mode === "plan" ? "Plan next turn" : "Work on task"}
                    description={
                      mode === "plan"
                        ? "Plan the task on the next turn."
                        : "Work on the task on the next turn."
                    }
                    selected={(collaboration?.selected ?? "default") === mode}
                    disabled={
                      !tab?.sessionId || tab.status !== "connected" ||
                      !canChooseCollaboration(collaboration, mode)
                    }
                    onClick={() => {
                      close();
                      if (tab?.sessionId)
                        bridge.changeCodexCollaboration(
                          tab.id,
                          tab.sessionId,
                          mode,
                        );
                    }}
                  />
                ))}
              {!collaboration?.available.length && (
                <div class={styles.notice}>
                  The engine has not offered other task modes. Permissions
                  remain selectable above.
                </div>
              )}
            </>
          )}
        </PermissionGroupRow>

        <PermissionGroupRow
          id="bridge-tools"
          icon="fa-shield-halved"
          name="Bridge tools"
          current={permissionShortName(toolsPolicy)}
          expanded={expanded === "bridge-tools"}
          inline={inline}
          onExpand={() => setExpanded("bridge-tools")}
          onToggle={() => toggleRow("bridge-tools")}
        >
          <div class={styles.groupLabel}>Workspace tool approvals</div>
          <div class={styles.notice}>
            {bridgeToolsHint(toolsOption.name, info)}
          </div>
          {PERMISSION_OPTIONS.map((option) => (
            <DropdownOption
              key={option.value}
              icon={option.icon}
              name={option.name}
              description={BRIDGE_TOOLS_DESCRIPTIONS[option.value]}
              selected={toolsPolicy === option.value}
              disabled={!tab}
              onClick={() => {
                close();
                if (tab)
                  bridge.changePermissionMode(
                    tab.id,
                    option.value,
                    tab.sessionId,
                    true,
                  );
              }}
            />
          ))}
        </PermissionGroupRow>
      </MenuKeys>
    </Dropdown>
  );
}
