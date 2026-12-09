// The host keeps each chat's draft, as the browser workspace host does. In
// KaminIDE the chat panel's own document state dies with the panel, so a draft
// kept there was lost when the panel closed. Same channels, same store (CAS by
// revision, one file per chat) and the same client in the webview.
import { ipcMain } from "@kaminide/host-compat";
import { WorkspaceDrafts } from "../../../../workspace/src/draft-state";

export interface DraftsIpcContext {
  storageDir: () => string;
  config: () => { serverUrl?: string; token?: string };
  /** Every view hears an accepted draft (workspace:draft:state). */
  published: (id: string, state: unknown) => void;
  /** The chats that are open: a draft of any other is gone with its chat. */
  tabIds: () => string[];
}

/** Which chat a tab shows. A tab id lives only as long as the process; the
 *  chat outlives it (KaminIDE gives its tabs new ids at every start), so the
 *  draft is filed under the chat. Without an owner a tab is its own chat. */
export interface DraftChats {
  key(tabId: string): string;
  /** Every chat that still exists, open in a tab or not. */
  live(): string[];
}

export interface NativeDrafts {
  prune(): void;
  /** Files drafts by the owner's chats from now on. */
  useChats(chats: DraftChats): void;
  /** The tab now belongs to its chat: a draft typed before that moves with it. */
  bound(tabId: string): void;
  /** The chat a tab shows now (its store key). */
  chat(tabId: string): string;
  /** Hears every tab that is bound to its chat (other per-chat state follows). */
  onBound(listener: (tabId: string) => void): void;
}

/** Drafts are scoped to the profile's server and token, like the browser host's. */
const NATIVE_ROOT = "kaminide-native";

export function registerDraftsIPC(ctx: DraftsIpcContext): NativeDrafts {
  let current: { key: string; drafts: WorkspaceDrafts } | undefined;
  const drafts = (): WorkspaceDrafts => {
    const { serverUrl = "", token = "" } = ctx.config();
    const key = JSON.stringify([serverUrl, token]);
    if (current?.key !== key)
      current = {
        key,
        drafts: new WorkspaceDrafts(
          ctx.storageDir(),
          NATIVE_ROOT,
          serverUrl,
          token,
        ),
      };
    return current.drafts;
  };
  let chats: DraftChats = { key: (id) => id, live: () => ctx.tabIds() };
  ipcMain.handle("workspace:draft:get", (_event: unknown, id: unknown) =>
    drafts().get(chats.key(String(id))),
  );
  ipcMain.handle(
    "workspace:draft:update",
    (_event: unknown, id: unknown, revision: unknown, value: unknown) => {
      const result = drafts().update(chats.key(String(id)), revision, value);
      if (result.accepted) ctx.published(String(id), result.state);
      return result;
    },
  );
  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      console.warn(`[bridge] Could not ${what}`, error);
    }
  };
  const boundListeners: Array<(tabId: string) => void> = [];
  return {
    prune: () =>
      guard("drop the drafts of closed chats", () =>
        drafts().prune(chats.live()),
      ),
    useChats: (next) => {
      chats = next;
    },
    bound: (tabId) => {
      guard("file a draft under its chat", () => {
        const moved = drafts().move(tabId, chats.key(tabId));
        if (moved) ctx.published(tabId, moved);
      });
      for (const listener of boundListeners)
        guard("bind a chat", () => listener(tabId));
    },
    chat: (tabId) => chats.key(tabId),
    onBound: (listener) => {
      boundListeners.push(listener);
    },
  };
}
