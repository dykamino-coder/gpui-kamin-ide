// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { render } from "preact";
import { act } from "preact/test-utils";
import { chatMenu } from "../../../server/src/shared/chat-menu";
import { KNOWN_ENGINES } from "../../shared/types";
import { engines } from "../signals/agent";
import { useSlashAutocomplete } from "./useSlashAutocomplete";

const state = vi.hoisted(() => ({
  tabs: { value: [] as { id: string; engine: string }[] },
  active: { value: "" },
  bridge: {
    listSkills: vi.fn(
      async (_tabId: string) => [] as { name: string; description: string }[],
    ),
  },
}));
vi.mock("../signals/tabs", () => ({
  tabs: state.tabs,
  activeTabId: state.active,
}));
vi.mock("./useBridge", () => ({ useBridge: () => state.bridge }));

let hook: ReturnType<typeof useSlashAutocomplete>;
const root = document.createElement("div");
function Probe(_props: { tabId?: string }) {
  hook = useSlashAutocomplete();
  return null;
}

afterEach(() => {
  act(() => render(null, root));
  engines.value = KNOWN_ENGINES;
  state.bridge.listSkills.mockReset();
  state.bridge.listSkills.mockResolvedValue([]);
});

it.each(KNOWN_ENGINES)(
  "completes the $id conversation catalog on legacy servers",
  async (engine) => {
    state.tabs.value = [{ id: "chat", engine: engine.id }];
    state.active.value = "chat";
    engines.value = KNOWN_ENGINES.map((info) => ({
      ...info,
      slashCommands: undefined,
    }));
    await act(async () => render(<Probe />, root));
    await act(async () => hook[1].onInput("/"));
    const menu = chatMenu(engine.slashCommands).map((command) => command.name);
    expect(hook[0].matches.map((command) => command.name)).toEqual(menu);
    for (const name of menu) {
      act(() => hook[1].onInput(name.slice(0, -1)));
      expect(hook[0].matches.map((command) => command.name)).toContain(name);
    }
    expect(hook[0].matches.map((command) => command.name)).not.toContain(
      "/login",
    );
  },
);

it.each([
  { catalog: [] },
  { catalog: ["/help"] },
  { catalog: ["/help", "/model"] },
])(
  "uses the registry conversation catalog, including an empty one ($catalog)",
  async ({ catalog }) => {
    state.tabs.value = [{ id: "chat", engine: "antigravity" }];
    state.active.value = "chat";
    engines.value = KNOWN_ENGINES.map((info) => ({
      ...info,
      slashCommands: catalog.map((name) => ({ name, description: name })),
      // Only the registry's catalog: user commands are covered below.
      supportsUserCommands: false,
    }));
    await act(async () => render(<Probe />, root));
    await act(async () => hook[1].onInput("/"));
    expect(hook[0].matches.map((command) => command.name).sort()).toEqual(
      [...catalog].sort(),
    );
    expect(state.bridge.listSkills).not.toHaveBeenCalled();
  },
);

it("switches catalogs and fetches user commands for the active tab only", async () => {
  state.tabs.value = [
    { id: "one", engine: "claude" },
    { id: "two", engine: "antigravity" },
  ];
  state.active.value = "one";
  state.bridge.listSkills.mockResolvedValue([
    { name: "native", description: "Tab one skill" },
  ]);
  await act(async () => render(<Probe />, root));
  await act(async () => hook[1].onInput("/"));
  expect(
    hook[0].matches.find((command) => command.name === "/native")?.description,
  ).toBe("Tab one skill");
  expect(state.bridge.listSkills).toHaveBeenCalledWith("one");
  state.bridge.listSkills.mockClear();
  await act(async () => {
    state.active.value = "two";
    render(<Probe tabId="two" />, root);
  });
  await act(async () => hook[1].onInput("/"));
  // Antigravity takes user commands too; they are fetched for this tab only.
  expect(hook[0].matches.map((command) => command.name)).toEqual([
    ...chatMenu(
      KNOWN_ENGINES.find((info) => info.id === "antigravity")!.slashCommands,
    ).map((command) => command.name),
    "/native",
  ]);
  expect(state.bridge.listSkills).toHaveBeenCalledWith("two");
  expect(state.bridge.listSkills).not.toHaveBeenCalledWith("one");
  await act(async () => {
    state.active.value = "one";
    render(<Probe tabId="one" />, root);
  });
  await act(async () => hook[1].onInput("/"));
  await act(async () => hook[1].onInput("/native"));
  expect(hook[0].matches.map((command) => command.name)).toEqual(["/native"]);
  expect(state.bridge.listSkills).toHaveBeenCalledWith("one");
});
