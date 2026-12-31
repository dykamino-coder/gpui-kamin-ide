//! Session mutations and authoritative snapshots.
use crate::host_link::ShellEvent;
use crate::state::hover_pill::{HoverPillUpdate, update_hover_pill_state};
use gpui::Context;
mod choice;
mod retry;
mod snapshot;

use crate::root::{ChipDrag, RootView};

impl RootView {
    /// Сессии: пины, переименование, активация, создание, порядок чипов.
    pub(crate) fn apply_sessions(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        if self.session_select.store.waiting && super::super::session_store::mutation(&event) {
            return;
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
            ShellEvent::ActivateSession(id) => {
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
                if self.zen_shown() {
                    self.zen_front(&id);
                } else if prev.as_ref().is_some_and(|pv| *pv != id) {
                    self.chat_comes(&id);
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
                // A second click while waiting invalidates the earlier receipt.
                // Ask for a fresh one even if the host has taken the first click.
                let again =
                    prev.as_ref() == Some(&id) && matches!(self.chat_cover, Some((_, None)));
                let action = if is_closed {
                    Some("open")
                } else {
                    again.then_some("again")
                };
                crate::host::session_select::select(generation, id, action);
            }
            ShellEvent::SessionSelectSettled(generation, answer) => {
                if answer.is_err() && generation == self.session_select.generation {
                    crate::host::rpc::toast(
                        &self.tx,
                        "error",
                        "Could not switch sessions. Your previous session is still selected."
                            .into(),
                    );
                }
                let decision = answer
                    .ok()
                    .and_then(|reply| self.session_select.answer(reply));
                if let Some(active) = self.session_select.settled(generation, decision) {
                    if let Some(snap) = self.sessions.as_mut() {
                        snap.active_session_id = active;
                    }
                    self.sync_editor_owner(cx);
                    self.switching_to = None;
                    self.chat_before_again(cx);
                    self.pending_view_resolve = false;
                    return;
                }
                self.ask_for_chat();
                if generation == self.session_select.generation {
                    self.watch_chat_cover(cx);
                }
            }
            ShellEvent::Chosen(press) => crate::web::held::decided(press),
            // Повтор из ошибки шторки: заново вызвать подтверждение, а не
            // ждать тот же ответ (H06, `state/chat_switch_retry.rs`).
            ShellEvent::RetryChatSwitch => self.retry_chat_switch(cx),
            ShellEvent::ChatBound(proof) => {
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
                if let Some(chat) = self.cover_target.as_deref() {
                    crate::web::held::shown(chat);
                }
            }
            ShellEvent::OpenSessionMenu(data, x, y) => {
                self.session_menu = Some(crate::ui::context_menu::SessionMenu { data, x, y });
            }
            ShellEvent::CloseSessionMenu => self.session_menu = None,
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
                crate::host::rpc::fire("kamin:sessions:newNoFolderSession", vec![]);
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
                // occlude() чипов глотает move и для root-порога — курсор над
                // ЧУЖИМ чипом при зажатой ЛКМ сам по себе доказывает драг
                if let Some(cd) = self.chip_drag.as_mut()
                    && id != cd.src
                {
                    cd.started = true;
                    cd.over = Some(id);
                }
            }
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
