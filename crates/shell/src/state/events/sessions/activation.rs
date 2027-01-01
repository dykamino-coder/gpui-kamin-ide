//! One action starts the local display, the keyboard wait and the host request.
use crate::host::{session_select, shown::Confirmation, webview_documents::CHAT_VIEW_ID};
use crate::root::RootView;
use gpui::Context;
use serde_json::{Value, json};

impl RootView {
    pub(super) fn pick_chat(&mut self, id: String, cx: &mut Context<Self>) {
        // A switch back to the old chat during a pending choice can leave
        // the same text on screen throughout. Skip overlapping switches.
        let settled = !self.cz.customize_open
            && self.session_select.idle()
            && !self.session_select.store.waiting
            && !matches!(self.chat_cover, Some((_, None)));
        let mut timed = None;
        self.cz.customize_open = false;
        // Closed sessions show a spinner until the host reports them open.
        let is_closed = self
            .sessions
            .as_ref()
            .and_then(|s| s.sessions.iter().find(|x| x.id == id))
            .is_some_and(|s| !s.open);
        if is_closed {
            self.switching_to = Some(id.clone());
        }
        let prev = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.clone());
        if self.zen_keeps_keys() {
            self.zen_front(&id);
        } else if prev.as_ref().is_some_and(|pv| *pv != id) {
            self.chat_comes(&id);
            if settled {
                timed = self.chat_cover.map(|(at, _)| at);
            }
        } else {
            self.chat_again(prev.is_none(), &id);
        }
        if let Some(snap) = self.sessions.as_mut() {
            snap.active_session_id = Some(id.clone());
        }
        self.sync_editor_owner(cx);
        let at = crate::host_link::t0().elapsed().as_secs_f32();
        eprintln!("[switch] activate {} t+{at:.2}s", &id[..8.min(id.len())]);
        // The chat that is chosen already answers nothing new.
        self.cover_expect_fresh |= is_closed || prev.as_ref() != Some(&id);
        self.reset_cover_retry();
        self.cover_target = Some(id.clone());
        self.pending_view_resolve = true;
        self.schedule_loader_tick(cx);
        let generation = self.session_select.begin(&id);
        crate::measurements::chat::selected(generation, timed);

        if !self.zen_shown() && !is_closed {
            self.preview(&id, generation);
        }
        if !self.session_select.store.waiting {
            let action = if is_closed { "open" } else { "again" };
            session_select::select(generation, id, Some(action), self.session_select.numbered());
        }
    }

    // A live document has the same durable record key as the native session.
    // Send only this key and the choice, never a second activation request.
    fn preview(&self, id: &str, generation: u64) {
        let key = self
            .sessions
            .as_ref()
            .and_then(|s| s.sessions.iter().find(|row| row.id == id))
            .and_then(|row| row.metadata.as_ref()?.get("bridgeChatKey")?.as_str());
        let script = format!(
            "window.__kaminPick?.({},{},{generation})",
            json!(key),
            json!(id)
        );
        crate::web::execute_script(CHAT_VIEW_ID, &script);
    }

    pub(super) fn pick_settled(
        &mut self,
        generation: u64,
        answer: Result<Value, String>,
        cx: &mut Context<Self>,
    ) {
        if generation != self.session_select.generation
            || self.session_select.store.waiting
            || self.session_select.idle()
        {
            return;
        }
        if answer.is_err() {
            crate::host::rpc::toast(
                &self.tx,
                "error",
                "Could not switch sessions. Your previous session is still selected.".into(),
            );
        }
        let decision = answer
            .ok()
            .and_then(|reply| self.session_select.answer(reply));
        if let Some(active) = self.session_select.settled(generation, decision) {
            if let Some(snap) = self.sessions.as_mut() {
                snap.active_session_id = active;
            }
            crate::web::execute_script(
                CHAT_VIEW_ID,
                &format!("window.__kaminPick?.(null,null,{generation})"),
            );
            self.sync_editor_owner(cx);
            self.switching_to = None;
            self.chat_before_again(cx);
            self.pending_view_resolve = false;
            return;
        }
        self.ask_for_chat();
        self.watch_chat_cover(cx);
    }
    pub(super) fn accept_chat(&mut self, proof: Confirmation) {
        let Some((began, None)) = self.chat_cover else {
            return;
        };
        if !proof.matches(
            self.cover_target.as_deref(),
            self.session_select.choice_since(began),
            began,
        ) || !proof.current_document()
            || crate::state::chat_switch_retry::switch_signal(true).is_none()
        {
            return;
        }
        self.cover_expect_fresh = false;
        self.chat_is_there();
        if !self.zen_shown() && !self.cz.customize_open {
            crate::measurements::chat::confirmed(proof.page_choice(), began);
        }
        if let Some(chat) = self.cover_target.as_deref() {
            crate::web::held::shown(chat, proof.tab);
        }
    }
}
