//! Session commands wait for an authoritative host list. Rejections revert
//! only optimistic fields not already superseded by a fresh host snapshot.
use super::model::RootView;
use crate::host_link::ShellEvent;
use std::collections::HashMap;

#[derive(Debug)]
pub(super) struct Store {
    seq: u64,
    pub waiting: bool,
    pins: HashMap<String, (bool, u64)>,
    open: HashMap<String, (bool, u64)>,
}
impl Default for Store {
    fn default() -> Self {
        Self {
            seq: 0,
            waiting: true,
            pins: Default::default(),
            open: Default::default(),
        }
    }
}
impl Store {
    pub fn request_sequence(&self, method: &str, args: &[serde_json::Value]) -> u64 {
        let Some(id) = args.first().and_then(serde_json::Value::as_str) else {
            return 0;
        };
        match method {
            "kamin:sessions:setPinned" => self.pins.get(id),
            "kamin:sessions:deactivate" => self.open.get(id),
            _ => None,
        }
        .map_or(0, |(_, n)| *n)
    }
    pub fn ready(&mut self) {
        self.waiting = false;
        self.pins.clear();
        self.open.clear();
    }
}

pub(super) fn mutation(event: &ShellEvent) -> bool {
    matches!(
        event,
        ShellEvent::ActivateSession(_)
            | ShellEvent::LocalSessionClosed(_)
            | ShellEvent::LocalSessionPinned(..)
            | ShellEvent::NewEmptySession
            | ShellEvent::NewSessionInFolderPrompt
            | ShellEvent::OpenSessionMenu(..)
            | ShellEvent::BeginRename(_)
            | ShellEvent::CommitRename
            | ShellEvent::ChipPress(..)
            | ShellEvent::ToggleNewSessionMenu(..)
            | ShellEvent::RetryChatSwitch
    )
}

impl RootView {
    pub(super) fn wait_for_session_list(&mut self) {
        self.session_select.store.waiting = true;
        self.session_menu = None;
        self.new_session_menu = None;
        self.tabs_overflow_open = None;
        self.chip_drag = None;
    }
    pub(super) fn session_list_error(&mut self, error: String) {
        if self.session_select.store.waiting {
            crate::host::rpc::toast(
                &self.tx,
                "error",
                format!("Session list unavailable: {error}"),
            );
        }
    }
    pub(super) fn optimistic_session(&mut self, id: String, pin: Option<bool>) {
        let Some(s) = self
            .sessions
            .as_mut()
            .and_then(|snap| snap.sessions.iter_mut().find(|s| s.id == id))
        else {
            return;
        };
        let store = &mut self.session_select.store;
        store.seq += 1;
        if let Some(pinned) = pin {
            store.pins.entry(id).or_insert((s.pinned, store.seq)).1 = store.seq;
            s.pinned = pinned;
        } else {
            store.open.entry(id).or_insert((s.open, store.seq)).1 = store.seq;
            s.open = false;
        }
    }
    pub(super) fn rollback_session(&mut self, method: &str, id: &str, seq: u64) {
        let Some(s) = self
            .sessions
            .as_mut()
            .and_then(|snap| snap.sessions.iter_mut().find(|s| s.id == id))
        else {
            return;
        };
        let store = &mut self.session_select.store;
        let (pending, field) = match method {
            "kamin:sessions:setPinned" => (&mut store.pins, &mut s.pinned),
            "kamin:sessions:deactivate" => (&mut store.open, &mut s.open),
            _ => return,
        };
        if let Some(&(before, n)) = pending.get(id)
            && n == seq
        {
            pending.remove(id);
            *field = before;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{AppContext as _, TestAppContext};
    use serde_json::json;

    fn snapshot() -> ShellEvent {
        ShellEvent::Sessions(json!({
            "projects": [],
            "sessions": [{
                "id": "a", "projectId": "p", "name": "a",
                "open": true, "createdAt": 1, "lastOpened": 1
            }],
            "activeSessionId": null
        }))
    }

    #[gpui::test]
    fn disconnected_snapshot_cannot_be_closed(cx: &mut TestAppContext) {
        cx.update(gpui_component::init);
        let (tx, _rx) = smol::channel::unbounded();
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        root.update(cx, |root, cx| {
            root.apply(snapshot(), cx);
            root.apply(ShellEvent::WsDisconnected, cx);
            root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
            assert!(root.sessions.as_ref().unwrap().sessions[0].open);
        });
    }

    #[gpui::test]
    fn recovery_tests_wait_reject_and_accept_a_late_list(cx: &mut TestAppContext) {
        cx.update(gpui_component::init);
        let (tx, rx) = smol::channel::unbounded();
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        let snap = snapshot();
        root.update(cx, |root, cx| {
            root.apply(
                ShellEvent::SessionListFailed("STORE_UNAVAILABLE".into()),
                cx,
            );
            assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(
                |e| matches!(e, ShellEvent::Toast(t) if t.message.contains("STORE_UNAVAILABLE"))
            ));
            root.apply(ShellEvent::ActivateSession("a".into()), cx);
            assert!(root.session_select.store.waiting);
            assert!(root.sessions.is_none() && root.cover_target.is_none());
            root.apply(snap.clone(), cx);
            assert!(!root.session_select.store.waiting);
            root.apply(ShellEvent::LocalSessionPinned("a".into(), true), cx);
            root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
            let current = &root.sessions.as_ref().unwrap().sessions[0];
            assert!(current.pinned && !current.open);
            for method in ["kamin:sessions:setPinned", "kamin:sessions:deactivate"] {
                let seq = root
                    .session_select
                    .store
                    .request_sequence(method, &[json!("a")]);
                root.apply(
                    ShellEvent::SessionMutationFailed(method, "a".into(), seq),
                    cx,
                );
            }
            let current = &root.sessions.as_ref().unwrap().sessions[0];
            assert!(current.open && !current.pinned);
            root.apply(ShellEvent::LocalSessionPinned("a".into(), true), cx);
            let stale =
                ShellEvent::SessionMutationFailed("kamin:sessions:setPinned", "a".into(), 1);
            root.apply(stale, cx);
            assert!(root.sessions.as_ref().unwrap().sessions[0].pinned);
            root.wait_for_session_list();
            root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
            assert!(root.sessions.as_ref().unwrap().sessions[0].open);
            root.apply(snap, cx);
            assert!(!root.session_select.store.waiting);
            assert!(!root.sessions.as_ref().unwrap().sessions[0].pinned);
        });
    }
}
