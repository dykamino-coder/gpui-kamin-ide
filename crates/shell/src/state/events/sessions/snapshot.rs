//! Reconcile a host snapshot before applying the next queued action.
use crate::root::RootView;
use gpui::Context;
use kamin_model::SessionsSnapshot;
impl RootView {
    pub(super) fn session_snapshot(&mut self, value: serde_json::Value, cx: &mut Context<Self>) {
        match serde_json::from_value::<SessionsSnapshot>(value) {
            Ok(mut snap) => {
                self.session_select.store.ready();
                // Снапшот прежнего клика не возвращает к нему, пока
                // хост не подтвердил последний (`session_select`).
                snap.active_session_id =
                    self.session_select.reconcile(snap.active_session_id.take());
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
                // Протокол шторки — как chat-switch-cover.ts оригинала:
                // расширение публикует bridgeShowing на активной сессии.
                // false = свитч принят (гейт открыт); true ПОСЛЕ false =
                // чат реально показывает новую сессию → шторка гаснет.
                // Свежий true отличаем от залежавшегося флагом expect_fresh.
                let showing = snap
                    .active_session_id
                    .as_deref()
                    .and_then(|id| snap.sessions.iter().find(|s| s.id == id))
                    .and_then(|s| s.metadata.as_ref())
                    .and_then(|m| m.get("bridgeShowing"))
                    .and_then(serde_json::Value::as_bool)
                    .and_then(crate::state::chat_switch_retry::switch_signal);
                match showing.filter(|_| snap.active_session_id == self.cover_target) {
                    Some(false) => self.cover_expect_fresh = false,
                    Some(true) if !self.cover_expect_fresh => {
                        self.chat_is_there();
                    }
                    _ => {}
                }
                let starts = self.sessions.is_none();
                if self.sessions.as_ref() != Some(&snap) {
                    let before = self.sessions.replace(snap);
                    if starts {
                        // The mode stands from the beginning, nobody has switched it.
                        self.zen.switch = Default::default();
                        self.first_chat_takes_keys();
                    } else if let Some(before) = before {
                        self.keys_follow(before.active_session_id.as_deref());
                    }
                    self.sync_editor_owner(cx);
                    if self.ed.owners.dirty_since_checkpoint {
                        self.checkpoint(cx);
                    }
                    self.prune_session_stash();
                    self.sync_documents(cx);
                }
            }
            Err(_) => self.list_failed("Invalid session list", cx),
        }
    }
}
