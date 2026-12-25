// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { TabInfo } from "@kamin/bridge-contracts/types";

const api = vi.hoisted(() => ({
  changeClaudePermissionMode: vi.fn(),
  changePermissionMode: vi.fn(),
  openPermissionConsole: vi.fn(),
  changeCodexCollaboration: vi.fn(),
}));

vi.mock("../../hooks/useBridge", () => ({ useBridge: () => api }));

import { PermissionsDropdown } from "./PermissionsDropdown";
import { permissionTriggerLabel } from "./permission-state";
import { activeTabId, tabs } from "../../signals/tabs";
import { jsonlEntriesByTab } from "../../signals/jsonl";

const root = document.createElement("div");
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
};

function mount(overrides: Partial<TabInfo> = {}): void {
  tabs.value = [
    {
      id: "tab",
      conversationId: "chat",
      sessionId: "session",
      engine: "claude",
      status: "connected",
      workspacePermission: undefined,
      ...overrides,
    } as TabInfo,
  ];
  act(() => render(<PermissionsDropdown />, root));
}

async function openMenu(): Promise<void> {
  await act(() => {
    root.querySelector<HTMLButtonElement>(".perm-trigger")!.click();
  });
  await settle();
}

function submenu(group: "console" | "bridge-tools"): HTMLElement {
  const row = root.querySelector<HTMLElement>(`[data-menu-row="${group}"]`)!;
  return row.nextElementSibling as HTMLElement;
}

function optionIn(
  group: "console" | "bridge-tools",
  name: string,
): HTMLElement | undefined {
  return [
    ...submenu(group).querySelectorAll<HTMLElement>("[data-menu-item]"),
  ].find((el) => el.querySelector(".perm-option-name")?.textContent === name);
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.append(root);
  activeTabId.value = "tab";
  jsonlEntriesByTab.value = new Map();
});

afterEach(() => {
  act(() => render(null, root));
  root.remove();
});

describe("permissionTriggerLabel", () => {
  it("shows one full label when Console and Bridge tools match, and both concise labels when they differ", () => {
    expect(
      permissionTriggerLabel("bypassPermissions", "bypassPermissions"),
    ).toBe("Bypass permissions");
    expect(permissionTriggerLabel("ask", "ask")).toBe("Manual");
    expect(permissionTriggerLabel("readOnly", "readOnly")).toBe("Plan");
    expect(permissionTriggerLabel("ask", "bypassPermissions")).toBe(
      "Manual · Tools: Bypass",
    );
    expect(permissionTriggerLabel("bypassPermissions", "readOnly")).toBe(
      "Bypass · Tools: Plan",
    );
    expect(permissionTriggerLabel("auto", "bypassPermissions")).toBe(
      "Auto · Tools: Bypass",
    );
    expect(permissionTriggerLabel("dontAsk", "acceptEdits")).toBe(
      "Deny · Tools: Accept edits",
    );
  });
});

describe("a Console choice the engine has not run yet", () => {
  it("keeps what runs on the trigger and names the choice as pending", async () => {
    mount({
      workspacePermission: "ask",
      permissionSelection: {
        workspace: "bypassPermissions",
        engine: "bypassPermissions",
        origin: "manual",
      },
      permissionPending: true,
      claudePermissions: {
        available: ["default", "bypassPermissions"],
        selected: "default",
        requested: "default",
        reason: "Claude must be idle at an empty prompt.",
      },
    });
    expect(root.querySelector(".perm-trigger")!.textContent).toBe(
      "Manual · Bypass pending",
    );
    await openMenu();
    await act(() => {
      root
        .querySelector<HTMLElement>('[data-menu-row="console"]')!
        .click();
    });
    await settle();
    const text = submenu("console").textContent!;
    expect(text).toContain("Engine permission change pending");
    expect(text).toContain("Claude must be idle at an empty prompt.");
  });
});

describe("PermissionsDropdown two-level menu", () => {
  it("opens level 1 with Console (CLI) and Bridge tools, opens level 2 via mouse, and updates each group independently", async () => {
    mount({
      workspacePermission: "bypassPermissions",
      claudePermissions: {
        available: ["default", "bypassPermissions"],
        selected: "default",
      },
    });

    expect(root.querySelector(".perm-trigger")?.textContent?.trim()).toBe(
      "Manual · Tools: Bypass",
    );
    await openMenu();

    const consoleRow = root.querySelector<HTMLElement>(
      '[data-menu-row="console"]',
    )!;
    const toolsRow = root.querySelector<HTMLElement>(
      '[data-menu-row="bridge-tools"]',
    )!;
    expect(consoleRow.textContent).toContain("Console (CLI)");
    expect(consoleRow.textContent).toContain("Manual");
    expect(toolsRow.textContent).toContain("Bridge tools");
    expect(toolsRow.querySelector("[class*=current]")?.textContent).toBe(
      "Bypass",
    );

    // Mouse hover opens Console submenu.
    await act(() => {
      consoleRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      consoleRow.dispatchEvent(
        new MouseEvent("mouseenter", { bubbles: false }),
      );
    });
    expect(consoleRow.getAttribute("aria-expanded")).toBe("true");
    expect(submenu("console").hidden).toBe(false);
    expect(optionIn("console", "Manual")?.getAttribute("aria-checked")).toBe(
      "true",
    );

    // Selecting in Console (CLI) updates engine + Bridge tools (no workspaceOnly flag).
    await act(() => {
      optionIn("console", "Accept edits")!.click();
    });
    expect(api.changePermissionMode).toHaveBeenLastCalledWith(
      "tab",
      "acceptEdits",
      "session",
    );
    expect(root.querySelector(".perm-menu.visible")).toBeNull();

    // Reopen and click Bridge tools row to open its submenu.
    await openMenu();
    const toolsRow2 = root.querySelector<HTMLElement>(
      '[data-menu-row="bridge-tools"]',
    )!;
    await act(() => toolsRow2.click());
    expect(toolsRow2.getAttribute("aria-expanded")).toBe("true");
    expect(submenu("bridge-tools").hidden).toBe(false);
    expect(
      optionIn("bridge-tools", "Bypass permissions")?.getAttribute(
        "aria-checked",
      ),
    ).toBe("true");

    // Selecting in Bridge tools passes workspaceOnly = true.
    await act(() => {
      optionIn("bridge-tools", "Plan")!.click();
    });
    expect(api.changePermissionMode).toHaveBeenLastCalledWith(
      "tab",
      "readOnly",
      "session",
      true,
    );
  });

  it.each([
    [
      "claude",
      {
        claudePermissions: {
          available: ["default", "bypassPermissions"],
          selected: "bypassPermissions",
        },
      },
    ],
    [
      "codex",
      {
        codexCollaboration: {
          available: ["default", "plan"],
          selected: "default",
        },
      },
    ],
    [
      "antigravity",
      {
        claudePermissions: {
          available: ["default", "plan"],
          selected: "default",
        },
      },
    ],
  ] as const)(
    "%s: Bridge tools describes what it changes and leaves the Console choice as it was",
    async (engine, state) => {
      // After "Manual" was chosen in Bridge tools only: the engine half is still Bypass.
      mount({
        engine,
        workspacePermission: "ask",
        permissionSelection: {
          workspace: "ask",
          engine: "bypassPermissions",
          origin: "manual",
        },
        ...(state as unknown as Partial<TabInfo>),
      });
      await openMenu();
      const consoleRow = root.querySelector<HTMLElement>(
        '[data-menu-row="console"]',
      )!;
      expect(consoleRow.querySelector("[class*=current]")?.textContent).toBe(
        "Bypass",
      );
      await act(() =>
        root
          .querySelector<HTMLElement>('[data-menu-row="bridge-tools"]')!
          .click(),
      );
      const tools = submenu("bridge-tools");
      // No Bridge tools choice promises anything about the engine's own questions.
      for (const option of tools.querySelectorAll<HTMLElement>(
        "[data-menu-item]",
      ))
        expect(option.textContent).not.toMatch(/engine/i);
      const hint = tools.querySelector("[class*=notice]")!.textContent!;
      expect(hint).toContain("Console (CLI) choice stays as it is");
      // Antigravity runs every tool through Bridge: the hint says so instead of
      // implying its tools are outside this choice.
      if (engine === "antigravity")
        expect(hint).toContain("runs all of its tools through Bridge");
      else expect(hint).not.toContain("runs all of its tools through Bridge");
    },
  );

  it("supports keyboard navigation across level 1 and level 2 (ArrowDown, ArrowRight, ArrowLeft, Enter)", async () => {
    mount();
    await openMenu();

    const consoleRow = root.querySelector<HTMLElement>(
      '[data-menu-row="console"]',
    )!;
    const toolsRow = root.querySelector<HTMLElement>(
      '[data-menu-row="bridge-tools"]',
    )!;
    expect(document.activeElement).toBe(consoleRow);

    // Move to Bridge tools and enter submenu with ArrowRight.
    await act(() => {
      consoleRow.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(toolsRow);
    await act(() => {
      toolsRow.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    await settle();
    expect(toolsRow.getAttribute("aria-expanded")).toBe("true");
    expect(submenu("bridge-tools").contains(document.activeElement)).toBe(true);

    // ArrowLeft leaves submenu and focuses parent row.
    await act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(toolsRow.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toolsRow);

    // Enter re-opens submenu and Enter on first option selects it.
    await act(() => {
      toolsRow.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    await settle();
    await act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(api.changePermissionMode).toHaveBeenLastCalledWith(
      "tab",
      "ask",
      "session",
      true,
    );
  });

  it("Escape closes an open submenu first (ignoring repeats), then closes the menu", async () => {
    const pressEscape = async (type: "keydown" | "keyup", repeat = false) => {
      await act(() => {
        (document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent(type, { key: "Escape", repeat, bubbles: true }),
        );
      });
      await settle();
    };
    mount();
    await openMenu();

    const row = root.querySelector<HTMLElement>('[data-menu-row="console"]')!;
    await act(() => row.click());
    await settle();
    expect(row.getAttribute("aria-expanded")).toBe("true");

    await pressEscape("keydown");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await pressEscape("keydown", true);
    expect(root.querySelector(".perm-menu.visible")).not.toBeNull();
    await pressEscape("keyup");
    await pressEscape("keydown");
    await pressEscape("keyup");
    expect(root.querySelector(".perm-menu.visible")).toBeNull();
  });

  it("preserves engine-specific options (Codex task mode, Claude retry/auto, Antigravity gateway, history fallback)", async () => {
    // Codex task mode inside Console submenu.
    mount({
      engine: "codex",
      codexCollaboration: {
        available: ["default", "plan"],
        selected: "default",
      },
    });
    expect(root.querySelector(".perm-trigger")?.textContent?.trim()).toBe(
      "Bypass permissions",
    );
    await openMenu();
    await act(() =>
      root.querySelector<HTMLElement>('[data-menu-row="console"]')!.click(),
    );
    await act(() => optionIn("console", "Plan next turn")!.click());
    expect(api.changeCodexCollaboration).toHaveBeenCalledWith(
      "tab",
      "session",
      "plan",
    );

    // Claude refused change retry + Console Auto disabled.
    mount({
      engine: "claude",
      workspacePermission: "ask",
      permissionSelection: {
        workspace: "ask",
        engine: "ask",
        origin: "manual",
      },
      claudePermissions: {
        available: ["default", "auto"],
        selected: "auto",
        reason: "Must be idle",
      },
    });
    expect(root.querySelector(".perm-trigger")?.textContent?.trim()).toBe(
      "Auto · Tools: Manual",
    );
    await openMenu();
    await act(() =>
      root.querySelector<HTMLElement>('[data-menu-row="console"]')!.click(),
    );
    expect(optionIn("console", "Auto")?.getAttribute("aria-disabled")).toBe(
      "true",
    );
    await act(() =>
      optionIn("console", "Retry engine permission change")!.click(),
    );
    expect(api.changePermissionMode).toHaveBeenLastCalledWith(
      "tab",
      "ask",
      "session",
    );

    // Antigravity gateway default native receipt follows workspace policy.
    mount({
      engine: "antigravity",
      workspacePermission: "dontAsk",
      claudePermissions: {
        available: ["default", "plan"],
        selected: "default",
      },
    });
    expect(root.querySelector(".perm-trigger")?.textContent?.trim()).toBe(
      "Deny on prompt",
    );

    // History fallback scoped to current engine + conversation (ignores other engine/chat/sidechain).
    jsonlEntriesByTab.value = new Map([
      [
        "tab",
        [
          {
            type: "permission-mode",
            permissionMode: "plan",
            engine: "claude",
            sessionId: "chat",
          },
          {
            type: "permission-mode",
            permissionMode: "default",
            engine: "antigravity",
            sessionId: "chat",
          },
          {
            type: "permission-mode",
            permissionMode: "default",
            engine: "claude",
            sessionId: "other",
          },
          {
            type: "permission-mode",
            permissionMode: "default",
            engine: "claude",
            sessionId: "chat",
            isSidechain: true,
          },
        ],
      ],
    ]);
    mount({ engine: "claude" });
    expect(root.querySelector(".perm-trigger")?.textContent?.trim()).toBe(
      "Plan · Tools: Bypass",
    );
  });
});
