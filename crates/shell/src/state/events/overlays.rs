//! Оверлеи: палитра, quick-open, quick-pick, модалки, тосты, тултипы,
//! меню и поповеры.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::CzEvent;
use crate::host_link::{self, ShellEvent};
use crate::state::fs_ops::respond_quick_pick;
use gpui::Context;

use super::toast_stack::{pending_shell_reply, respond_to_host};
use crate::root::RootView;

impl RootView {
    /// A press or a drag keeps tooltips away until the mouse moves on.
    pub(super) fn shows_new_tooltip(&self, text: &str) -> bool {
        self.popovers.tooltip_blocked_at.is_none()
            && !crate::drag_flag::active()
            && self
                .tooltip_live
                .as_ref()
                .is_none_or(|(shown, _)| shown != text)
    }

    /// The place is that of the first report: the tooltip does not run after the
    /// pointer.
    pub(crate) fn show_tooltip(
        &mut self,
        text: gpui::SharedString,
        spot: crate::ui::tooltip::Spot,
    ) {
        if self.shows_new_tooltip(&text) {
            self.tooltip_live = Some((text, spot));
        }
    }

    /// Оверлеи: палитра, quick-open, quick-pick, модалки, тосты, тултипы.
    pub(crate) fn apply_overlays(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::TooltipShow(text, spot) => self.show_tooltip(text.into(), spot),
            ShellEvent::TooltipHide => {
                self.tooltip_live = None;
            }
            ShellEvent::CloseInputOverlays => {
                self.palette_open = false;
                self.palette_input = None;
                self.palette_sub = None;
                self.sov.close_quick_open();
                self.sov.close_find();
                self.sov.ws_open = false;
                self.close_ws();
            }
            ShellEvent::Cz(CzEvent::ExplorerMenuItems(items)) => self.explorer_menu = items,
            ShellEvent::QuickPickShow(req_id, items, options) => {
                // Новый пик поверх невыбранного старого: старый отменяем
                if let Some(old) = self.quick_pick.take() {
                    respond_quick_pick(old.req_id, None);
                }
                self.quick_pick = Some(crate::ui::quick_pick::QuickPickState::from_request(
                    req_id, &items, &options,
                ));
                self.qp_input = None;
            }
            ShellEvent::CloseToolTabMenu => {
                self.tool_tab_menu = None;
                self.tool_menu_sub = false;
            }
            ShellEvent::ToolMenuSub(open) => self.tool_menu_sub = open,
            ShellEvent::Cz(CzEvent::InstallVsixPrompt) => {
                let rx = cx.prompt_for_paths(gpui::PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple: false,
                    prompt: None,
                });
                let tx = self.tx.clone();
                cx.spawn(async move |_, _| {
                    if let Ok(Ok(Some(paths))) = rx.await
                        && let Some(path) = paths.first()
                    {
                        let path = path.to_string_lossy().to_string();
                        std::thread::spawn(move || {
                            let name = crate::file_names::basename_of(&path);
                            let failed = format!("“{name}” was not installed");
                            if crate::host::rpc::request_shown(
                                "kamin:extensions:installVsix",
                                vec![serde_json::json!(path)],
                                &tx,
                                &failed,
                            ) {
                                let done = "Extension installed".into();
                                crate::host::rpc::toast(&tx, "success", done);
                            }
                            host_link::request_status(tx.clone());
                            crate::state::fs_ops::request_extensions_pub(tx);
                        });
                    }
                })
                .detach();
            }
            ShellEvent::QuickPickToggle(i) => {
                if let Some(qp) = self.quick_pick.as_mut() {
                    qp.toggle(i);
                }
            }
            ShellEvent::QuickPickResolve(req_id, indices) => {
                self.quick_pick = None;
                self.qp_input = None;
                respond_quick_pick(req_id, indices);
            }
            ShellEvent::ConfirmModal => {
                if let Some(modal) = self.modal.take() {
                    self.run_modal_action(modal, None, cx);
                }
            }
            ShellEvent::ConfirmModalInput(value) => {
                if let Some(modal) = self.modal.take() {
                    self.run_modal_action(modal, Some(value), cx);
                }
            }
            ShellEvent::CloseModal => {
                self.cancel_modal();
            }
            ShellEvent::CloseToolPicker => {
                self.tool_picker = None;
                self.file_panel_menu = None;
            }
            ShellEvent::TogglePalette => {
                self.palette_open = !self.palette_open;
                if self.palette_open {
                    host_link::request_commands(self.tx.clone());
                } else {
                    self.palette_input = None;
                    self.palette_sub = None;
                }
            }
            ShellEvent::ClosePalette => {
                self.palette_open = false;
                self.palette_input = None;
                self.palette_sub = None;
            }
            ShellEvent::PaletteGate(entries, ctx) => {
                self.palette_menu = entries;
                self.context_keys = ctx.into_iter().collect();
            }
            ShellEvent::Toast(t) => self.push_toast(t),
            ShellEvent::OwnedToast(t, owner) => self.push_owned_toast(t, &owner),
            ShellEvent::CloseOwnedToasts(owner) => self.close_owned_toasts(&owner),
            ShellEvent::ToastAction(id, label) => {
                if id == crate::ui::toasts::Toast::UNSENT_ID && label == "Copy text" {
                    #[cfg(windows)]
                    self.copy_unsent(gpui_windows::try_write_clipboard_text);
                    #[cfg(not(windows))]
                    self.copy_unsent(|text| {
                        cx.write_to_clipboard(gpui::ClipboardItem::new_string(text.to_owned()));
                        cx.read_from_clipboard()
                            .and_then(|item| item.text())
                            .as_deref()
                            == Some(text)
                    });
                    return;
                }
                if let Some(req_id) = pending_shell_reply(&id, false) {
                    self.answered_toasts.insert(id.clone());
                    respond_to_host(req_id, serde_json::json!(label));
                }
                let _ = self.tx.try_send(ShellEvent::DismissToast(id));
            }
            ShellEvent::DismissToast(id) => self.dismiss_toast(id),
            ShellEvent::ExpireToast(id, timer) => self.expire_toast(id, timer),
            ShellEvent::ToastGone(id, timer) => self.remove_toast(id, timer),
            ShellEvent::ShowToastDetails(id) => self.show_toast_details(id),
            ShellEvent::WebMenu(menu) => {
                crate::web::set_menu_open(menu.is_some());
                self.web_menu = menu;
            }
            ShellEvent::WebMenuCmd(view, cmd) => {
                crate::web::execute_menu_command(&view, cmd);
                crate::web::set_menu_open(false);
                self.web_menu = None;
            }
            ShellEvent::FocusStep(forward) => {
                // `apply` без окна — переход делаем на ближайшем кадре
                self.pending_focus_step = Some(forward);
                cx.notify();
            }
            ShellEvent::OverlayMove(delta) => self.move_overlay_active(delta, cx),
            ShellEvent::ToggleLayoutPopover => {
                self.layout_popover = self.toggles_open("layout_popover");
            }
            ShellEvent::ToggleStyleWindow => {
                self.style_window = self.toggles_open("style_window");
                if self.style_window {
                    self.open_style_window();
                }
            }
            ShellEvent::OverlayRowHover(kind, idx) => match kind {
                "qo" => self.sov.qo_active = idx,
                "fif" => self.sov.fif_active = idx,
                "palette" => self.sov.palette_active = idx,
                _ => self.sov.ws_active = idx,
            },
            ShellEvent::SetOverlayQuery(which, text) => {
                self.probe_query = Some((which, text));
            }
            ShellEvent::ExternalToast(t) => {
                self.record_toast(&t);
                let opts = crate::toast::ToastOpts {
                    kind: crate::toast::ToastKind::parse(&t.severity),
                    title: t.title.unwrap_or_default(),
                    message: t.message,
                    sticky: t.sticky,
                    actions: t.actions,
                };
                cx.defer(move |cx| crate::toast::show(opts, cx));
            }
            ShellEvent::ToggleWorkspaceSymbols => {
                self.sov.ws_open = !self.sov.ws_open;
                if !self.sov.ws_open {
                    self.close_ws();
                }
            }
            ShellEvent::CloseWorkspaceSymbols => {
                self.sov.ws_open = false;
                self.close_ws();
            }
            ShellEvent::WorkspaceSymbolsResults(g, hits) if self.sov.ws_gen == g => {
                self.sov.ws_says = Some(hits.as_ref().err().copied().unwrap_or("No symbols"));
                self.sov.ws_results = hits.unwrap_or_default();
                self.sov.ws_stale = false;
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
