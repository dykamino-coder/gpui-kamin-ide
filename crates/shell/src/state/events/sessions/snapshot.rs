//! Проверяем непрерывность изменений списка перед следующим действием.
use crate::root::RootView;
use gpui::Context;
use kamin_model::{SessionsSnapshot, session_delta::SessionDelta};
impl RootView {
    pub(super) fn session_snapshot(&mut self, value: serde_json::Value, cx: &mut Context<Self>) {
        let delta = value.get("delta").is_some();
        let sequence = value["sequence"].as_u64();
        let previous = self.session_select.store.sequence;
        if sequence < previous {
            if self.session_select.store.waiting {
                self.refresh_list(cx);
            }
            return;
        }
        self.session_select.store.sequence = sequence;
        if (delta && self.session_select.store.waiting) || !self.session_select.accepts(&value) {
            if delta || self.session_select.store.waiting {
                self.refresh_list(cx);
            }
            return;
        }
        // A list may carry an explicit receipt, also before the RPC returns.
        // Matching names alone say nothing about which click was answered.
        let receipt = value["shellChoice"].as_u64().map(|choice| (choice, serde_json::json!({
            "activeSessionId":value["activeSessionId"],"activeRevision":value["activeRevision"]
        })));
        if let Some((choice, reply)) = receipt {
            self.pick_settled(choice, Ok(reply), cx);
        }
        let starts = self.sessions.is_none();
        let before = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.clone());
        let changed = if delta {
            let Ok(frame) = serde_json::from_value::<SessionDelta>(value) else {
                return self.refresh_list(cx);
            };
            let id = frame.id().map(str::to_owned);
            let Some(snap) = self.sessions.as_mut() else {
                return self.refresh_list(cx);
            };
            let Some(changed) = frame.apply(snap, previous) else {
                return self.refresh_list(cx);
            };
            if let Some(id) = id {
                self.session_select.store.updated(&id);
            }
            snap.active_session_id = self.session_select.reconcile(snap.active_session_id.take());
            changed || snap.active_session_id != before
        } else {
            let Ok(mut snap) = serde_json::from_value::<SessionsSnapshot>(value) else {
                self.refresh_list(cx);
                return self.list_failed("Invalid session list", cx);
            };
            if self.session_select.store.waiting
                && let Some((generation, id)) = self.session_select.pending()
            {
                // Restore only an open selection. Never reopen a chat on recovery.
                crate::host::session_select::select(
                    generation,
                    id,
                    Some("again"),
                    self.session_select.numbered(),
                );
            }
            self.session_select.store.ready();
            // Снапшот прежнего клика не возвращает к нему, пока
            // хост не подтвердил последний (`session_select`).
            snap.active_session_id = self.session_select.reconcile(snap.active_session_id.take());
            let changed = self.sessions.as_ref() != Some(&snap);
            self.sessions = Some(snap);
            changed
        };
        let Some(snap) = &self.sessions else { return };
        // Сессия поднялась → гасим switching-спиннер чипа
        if let Some(id) = self.switching_to.as_deref()
            && snap.sessions.iter().any(|s| s.id == id && s.open)
        {
            self.switching_to = None;
        }
        // Сессия подтверждена хостом — дорезолвить только вью,
        // которые ЕЩЁ НЕ подняты (первая активация из пустого
        // состояния). Ре-резолв уже живого вью заставляет
        // расширение прислать HTML заново → iframe перегружается
        // с нуля — ЭТО и была «перезагрузка чата на каждом
        // переключении»: тёплый свитч не должен трогать вебвью.
        if self.pending_view_resolve && snap.active_session_id.is_some() {
            self.pending_view_resolve = false;
            for view in crate::host_link::KNOWN_WEBVIEWS {
                crate::host_link::resolve_webview((*view).to_string());
            }
        }
        // A snapshot can tell us the switch was accepted. Even a
        // false/true pair can belong to the previous A in A-B-A.
        // Only ChatBound identifies the document and the choice.
        let showing = snap
            .active_session_id
            .as_deref()
            .and_then(|id| snap.sessions.iter().find(|s| s.id == id))
            .and_then(|s| s.metadata.as_ref())
            .and_then(|m| m.get("bridgeShowing"))
            .and_then(serde_json::Value::as_bool)
            .and_then(crate::state::chat_switch_retry::switch_signal);
        if showing == Some(false) && snap.active_session_id == self.cover_target {
            self.cover_expect_fresh = false;
        }
        if changed {
            if starts {
                // The mode stands from the beginning, nobody has switched it.
                self.zen.switch = Default::default();
                self.first_chat_takes_keys();
            } else {
                self.keys_follow(before.as_deref(), cx);
            }
            self.sync_editor_owner(cx);
            if self.ed.owners.dirty_since_checkpoint {
                self.checkpoint(cx);
            }
            self.prune_session_stash();
            self.sync_documents(cx);
        }
    }
}

#[gpui::test]
fn session_delta_waits_for_a_current_list_after_a_gap(cx: &mut gpui::TestAppContext) {
    use crate::host_link::ShellEvent;
    use gpui::AppContext as _;
    use serde_json::json;
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let row = |name: &str| json!({"id":"a","projectId":"p","name":name,"open":true,"createdAt":1,"lastOpened":1});
    let list = |sequence, name: &str| {
        ShellEvent::Sessions(json!({
            "sequence":sequence,"projects":[],"sessions":[row(name)],"activeSessionId":null
        }))
    };
    let delta = |sequence| {
        ShellEvent::Sessions(json!({
            "sequence":sequence,"activeSessionId":null,"delta":{"id":"a","index":0,"row":row("new")}
        }))
    };
    root.update(cx, |root, cx| {
        root.ws_connected = true;
        root.apply(list(0, "old"), cx);
        root.apply(delta(1), cx);
        assert_eq!(root.sessions.as_ref().unwrap().sessions[0].name, "new");
        root.apply(delta(3), cx);
        assert!(root.session_select.store.waiting);
        root.apply(delta(4), cx);
        root.apply(list(3, "late"), cx);
        assert!(root.session_select.store.waiting);
        assert_eq!(root.sessions.as_ref().unwrap().sessions[0].name, "new");
        root.apply(list(4, "latest"), cx);
        assert!(!root.session_select.store.waiting);
        assert_eq!(root.sessions.as_ref().unwrap().sessions[0].name, "latest");
        root.session_select.reconnected();
        root.apply(list(0, "restart"), cx);
        assert_eq!(root.sessions.as_ref().unwrap().sessions[0].name, "restart");
    });
}
