//! Session commands wait for an authoritative host list. Rejections revert
//! only optimistic fields not already superseded by a fresh host snapshot.
use super::model::RootView;
use crate::host_link::ShellEvent;
use std::collections::HashMap;

#[derive(Debug)]
pub(super) struct Store {
    seq: u64,
    /// Highest publication seen on this connection, even while waiting for a list.
    pub sequence: Option<u64>,
    pub waiting: bool,
    pub retry: Retry,
    /// What the empty list says while it waits.
    notice: Option<&'static str>,
    pins: HashMap<String, (bool, u64)>,
    open: HashMap<String, (bool, u64)>,
}
impl Default for Store {
    fn default() -> Self {
        Self {
            seq: 0,
            sequence: None,
            waiting: true,
            retry: Default::default(),
            notice: None,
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
    pub fn updated(&mut self, id: &str) {
        self.pins.remove(id);
        self.open.remove(id);
    }
    pub fn ready(&mut self) {
        self.retry.cancel();
        self.waiting = false;
        self.notice = None;
        self.pins.clear();
        self.open.clear();
    }
}

pub(super) fn mutation(event: &ShellEvent) -> bool {
    matches!(
        event,
        ShellEvent::ActivateSession(_)
            | ShellEvent::ToggleProjectCollapse(_)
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
    pub(super) fn visible_list(&self) -> Option<&kamin_model::SessionsSnapshot> {
        self.sessions.as_ref()
    }
    pub(super) fn list_message(&self) -> Option<&'static str> {
        let store = &self.session_select.store;
        if !store.waiting {
            return None;
        }
        if self.sessions.is_some() {
            return Some("Reconnecting…");
        }
        store.notice
    }
    pub(super) fn wait_for_session_list(&mut self) {
        self.session_select.store.retry.cancel();
        self.session_select.store.waiting = true;
        self.session_menu = None;
        self.new_session_menu = None;
        self.tabs_overflow_open = None;
        if self.chip_drag.as_ref().is_some_and(|drag| drag.started) {
            self.chip_drag = None;
        }
    }
    /// Only the store itself can say that its file is unreadable. A timeout or a
    /// host that is still starting is a wait, not a reason to alarm the person.
    pub(super) fn session_list_error(&mut self, error: &str) {
        let store = &mut self.session_select.store;
        if store.waiting {
            store.notice = Some(if error == "STORE_UNAVAILABLE" {
                crate::ui::sessions_list::UNAVAILABLE
            } else {
                store.notice.unwrap_or(crate::ui::sessions_list::LOADING)
            });
        }
    }
    pub(super) fn start_list_deadline(cx: &mut gpui::Context<Self>) {
        let timer = cx
            .background_executor()
            .timer(std::time::Duration::from_secs(3));
        cx.spawn(async move |view, cx| {
            timer.await;
            let _ = view.update(cx, |root, cx| {
                if root.session_select.store.waiting && root.sessions.is_none() {
                    root.session_list_error("slow start");
                    cx.notify();
                }
            });
        })
        .detach();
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

#[derive(Default, Debug)]
pub(super) struct Retry {
    serial: u64,
    delay_ms: u64,
    scheduled: bool,
}
impl Retry {
    fn cancel(&mut self) {
        self.serial += 1;
        self.scheduled = false;
        self.delay_ms = 0;
    }
    pub fn schedule(&mut self) -> Option<(u64, std::time::Duration)> {
        if self.scheduled {
            return None;
        }
        self.scheduled = true;
        self.serial += 1;
        self.delay_ms = (self.delay_ms * 2).clamp(200, 6400);
        Some((self.serial, std::time::Duration::from_millis(self.delay_ms)))
    }
    pub fn current(&self, id: u64) -> bool {
        self.scheduled && id == self.serial
    }
    pub fn finish(&mut self, id: u64) -> bool {
        if !self.current(id) {
            return false;
        }
        self.scheduled = false;
        true
    }
}
#[cfg(test)]
mod tests;
