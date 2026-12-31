//! Session mutations and authoritative snapshots.
use crate::host_link::ShellEvent;
use crate::state::hover_pill::{HoverPillUpdate, update_hover_pill_state};
use gpui::Context;
mod activation;
mod choice;
mod recipient;
mod retry;
mod snapshot;

use crate::root::{ChipDrag, RootView};

impl RootView {
    /// Сессии: пины, переименование, активация, создание, порядок чипов.
    pub(crate) fn apply_sessions(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        if self.session_select.store.waiting && super::super::session_store::mutation(&event) {
            // Reconnecting with a live page still permits a local choice.
            if !matches!(&event, ShellEvent::ActivateSession(id) | ShellEvent::ChipPress(id, ..) if self.sessions.as_ref()
                .is_some_and(|snap| snap.sessions.iter().any(|s| s.id == *id && s.open)))
            {
                return;
            }
        }
        match event {
            ShellEvent::LocalSessionPinned(id, pinned) => self.optimistic_session(id, Some(pinned)),
            ShellEvent::LocalSessionClosed(id) => self.optimistic_session(id, None),
            ShellEvent::SessionListFailed(error) => self.list_failed(&error, cx),
            ShellEvent::SessionListRetry(id, link) => self.retry_list(id, link, cx),
            ShellEvent::InitialSessionList(v) if self.session_select.store.waiting => {
                self.session_snapshot(v, cx)
            }
            ShellEvent::SessionRefresh => self.refresh_list(cx),
            ShellEvent::SessionMutationFailed(method, id, seq) => {
                self.rollback_session(method, &id, seq)
            }
            ShellEvent::Sessions(value) => self.session_snapshot(value, cx),
            ShellEvent::ToggleProjectCollapse(pid) => {
                if !self.expanded_projects.remove(&pid) {
                    self.expanded_projects.insert(pid);
                }
            }
            ShellEvent::ActivateSession(id) => self.pick_chat(id, cx),
            ShellEvent::SessionSelectSettled(generation, answer) => {
                self.pick_settled(generation, answer, cx)
            }
            ShellEvent::SessionTextLeft => self.offer_unsent(),
            ShellEvent::SessionRecipient(number, id) => {
                self.accept_recipient(number, id.as_deref())
            }
            ShellEvent::Chosen(press) => {
                let active = self.sessions.as_ref();
                let active = active.and_then(|snap| snap.active_session_id.clone());
                self.chosen(press, active.as_deref());
            }
            // Повтор из ошибки шторки: заново вызвать подтверждение, а не
            // ждать тот же ответ (H06, `state/chat_switch_retry.rs`).
            ShellEvent::RetryChatSwitch => self.retry_chat_switch(cx),
            ShellEvent::ChatBound(proof) => self.accept_chat(proof),
            ShellEvent::OpenSessionMenu(data, x, y) => {
                self.session_menu = Some(crate::ui::context_menu::SessionMenu { data, x, y });
            }
            ShellEvent::CloseSessionMenu => self.close_session_menu(),
            ShellEvent::OpenRenamePresetPrompt(old) => {
                self.present_modal(crate::ui::modal::Modal {
                    title: "Rename layout".into(),
                    // `showPrompt({title, placeholder})` — кнопка всегда «OK»
                    prompt: Some(old.clone()),
                    placeholder: Some("Layout name".into()),
                    ..crate::ui::modal::Modal::of(crate::ui::modal::ModalAction::RenamePreset {
                        old,
                    })
                });
            }
            ShellEvent::ToggleNewSessionMenu(x, y) => {
                let open = self.toggles_open("new_session_menu");
                self.new_session_menu = open.then_some((x, y));
            }
            ShellEvent::NewEmptySession => {
                self.new_session_menu = None;
                self.apply_connection(
                    ShellEvent::HostRpc("kamin:sessions:newNoFolderSession", vec![], None),
                    cx,
                );
            }
            ShellEvent::NewSessionInFolderPrompt => {
                self.new_session_menu = None;
                let rx = cx.prompt_for_paths(gpui::PathPromptOptions {
                    files: false,
                    directories: true,
                    multiple: false,
                    prompt: None,
                });
                cx.spawn(async move |_, _| {
                    if let Ok(Ok(Some(paths))) = rx.await
                        && let Some(path) = paths.first()
                    {
                        let path = path.to_string_lossy().to_string();
                        crate::host_link::send_rpc(
                            "kamin:sessions:newSessionInFolder",
                            vec![serde_json::json!(path)],
                        );
                    }
                })
                .detach();
            }
            ShellEvent::BeginRename(id) => self.begin_rename(id),
            ShellEvent::CommitRename => {
                if let (Some(id), Some(input)) = (&self.renaming_session, &self.rename_input) {
                    let name = input.read(cx).value().trim().to_string();
                    if !name.is_empty() {
                        let id = id.clone();
                        crate::host::rpc::fire(
                            "kamin:sessions:rename",
                            vec![serde_json::json!(id), serde_json::json!(name)],
                        );
                    }
                }
                self.renaming_session = None;
                self.rename_input = None;
                self.rename_sub = None;
            }
            ShellEvent::CancelRename => {
                self.renaming_session = None;
                self.rename_input = None;
                self.rename_sub = None;
            }
            ShellEvent::ChipPress(id, x, y) => {
                self.chip_drag = Some(ChipDrag {
                    src: id,
                    start: (x, y),
                    started: false,
                    over: None,
                });
            }
            ShellEvent::ChipDragOver(id) => {
                if let Some(cd) = self.chip_drag.as_mut()
                    && id != cd.src
                {
                    cd.started = true;
                    cd.over = Some(id);
                }
            }
            ShellEvent::GestureEnded => drop(self.release_press()),
            ShellEvent::PressReleased => {
                if let Some(id) = self.release_press() {
                    self.apply_sessions(ShellEvent::ActivateSession(id), cx);
                }
            }
            ShellEvent::HoverPill {
                id,
                source,
                hovered,
            } => {
                // Драг ручки: пилюля не всплывает (мерцала под мышью).
                // Строка в inline rename: enter игнорируется.
                if hovered && crate::drag_flag::active()
                    || !crate::state::rename_transition::hover_allowed(
                        self.renaming_session.as_deref(),
                        &id,
                        hovered,
                    )
                {
                    return;
                }

                if let HoverPillUpdate::Inactive { id, generation } = update_hover_pill_state(
                    &mut self.hover_pill,
                    &mut self.hover_pill_anchor,
                    &mut self.hover_pill_panel,
                    &mut self.hover_pill_gen,
                    id,
                    source,
                    hovered,
                ) {
                    // Grace остаётся страховкой для редких пропущенных
                    // mouse-move, но зазор теперь покрыт реальным hitbox.
                    cx.spawn(async move |this, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(160))
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            let still_hovered = this.hover_pill_anchor.as_deref()
                                == Some(id.as_str())
                                || this.hover_pill_panel.as_deref() == Some(id.as_str());
                            if this.hover_pill_gen == generation
                                && this.hover_pill.as_deref() == Some(id.as_str())
                                && !still_hovered
                            {
                                this.hover_pill = None;
                                cx.notify();
                            }
                        });
                    })
                    .detach();
                }
            }
            ShellEvent::DismissHoverPill => {
                self.dismiss_hover_pill();
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
