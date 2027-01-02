//! Enter корня: приоритет оверлеев и подтверждение inline rename.

use crate::actions::PressEnter;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use gpui::{Context, Window};

impl RootView {
    pub(super) fn press_enter(
        &mut self,
        _: &PressEnter,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Prompt ловит Enter сам. До установки фокуса учитываем безопасную
        // кнопку текущего диалога, даже если прошлый оставил фокус на Confirm.
        if let Some(modal) = self.modal.as_ref().filter(|m| m.prompt.is_none()) {
            let confirm = if self.modal_autofocus_pending {
                modal.default_button() == "modal-confirm"
            } else if crate::ui::focus_ring::is_focused("modal-cancel", window) {
                false
            } else {
                modal.default_button() == "modal-confirm"
                    || crate::ui::focus_ring::is_focused("modal-confirm", window)
            };
            let _ = self.tx.try_send(if confirm {
                ShellEvent::ConfirmModal
            } else {
                ShellEvent::CloseModal
            });
            cx.notify();
            return;
        }
        if let Some(qp) = self.quick_pick.take() {
            // Ответ QuickPick — ИНДЕКСЫ выбранных пунктов.
            // multi → отмеченные, single → первый ОТФИЛЬТРОВАННЫЙ
            // не-сепаратор (`QuickPickModal.tsx:83-87`); раньше здесь
            // безусловно уезжал `[0]` — мимо фильтра, мимо чекбоксов
            // и с риском вернуть сепаратор
            let query = self
                .qp_input
                .as_ref()
                .map(|inp| inp.read(cx).value().to_string())
                .unwrap_or_default();
            let pick = qp.enter_pick(&query);
            self.qp_input = None;
            let _ = self
                .tx
                .try_send(ShellEvent::QuickPickResolve(qp.req_id, pick));
            cx.notify();
            return;
        }
        if self.sov.ws_open {
            // The rows of the previous text stay until the answer comes, and are not what is asked for.
            let hit = self.sov.ws_results.get(self.ws_active_idx());
            if let Some(hit) = hit.filter(|_| !self.sov.ws_stale) {
                let ev = match hit.line {
                    Some(l) => ShellEvent::Ed(EdEvent::OpenFileAt(hit.uri.clone(), l)),
                    None => ShellEvent::Ed(EdEvent::OpenFile(hit.uri.clone())),
                };
                let _ = self.tx.try_send(ev);
                let _ = self
                    .tx
                    .try_send(ShellEvent::Ed(EdEvent::SetFileMode("files")));
                self.sov.ws_open = false;
                self.close_ws();
            }
        } else if self.sov.fif_open {
            self.activate_find_hit(self.sov.fif_gen, self.fif_active_idx());
        } else if self.sov.quickopen_open {
            self.activate_quick_hit(self.sov.qo_gen, self.qo_active_idx());
        } else if self.palette_open {
            let items = self.palette_items(cx);
            let active =
                crate::list_cursor::ListCursor::index(self.sov.palette_active, items.len());
            if let Some(command) = items.get(active) {
                let _ = self.tx.try_send(ShellEvent::RunCommand(command.id.clone()));
            }
        } else if let Some(id) = self.renaming_session.clone() {
            // Root keymap потребляет Enter раньше on_key_down строки.
            let _ = self.tx.try_send(ShellEvent::CommitRename);
            // Хэндл инпута умирает вместе с ним: без возврата фокус остаётся
            // на мёртвом id, и Tab/F2 не доходят до Root до первого клика.
            self.leave_rename(&id);
        } else if self.modal.is_none() {
            // Nothing above the window waits for Enter: the focused control does.
            cx.propagate();
            return;
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::workspace_symbols::SymbolHit;
    use gpui::{AppContext as _, TestAppContext, VisualTestContext};

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl gpui::IntoElement {
            gpui::Empty
        }
    }

    #[gpui::test]
    fn enter_opens_the_symbol_and_closes_the_search(cx: &mut TestAppContext) {
        cx.update(gpui_component::init);
        let (tx, rx) = smol::channel::unbounded();
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        let w = cx.add_window(|_, _| Blank);
        let mut cx = VisualTestContext::from_window(*w, cx);
        let mut enter = |hits: Vec<SymbolHit>, stale: bool| {
            cx.update(|window, cx| {
                root.update(cx, |r, cx| {
                    r.sov.ws_open = true;
                    r.sov.ws_results = hits;
                    r.sov.ws_stale = stale;
                    r.press_enter(&PressEnter, window, cx);
                    (r.sov.ws_open, r.sov.ws_results.len())
                })
            })
        };
        // Nothing to open yet: the search stays for the next letter.
        assert_eq!(enter(vec![], false), (true, 0));
        assert!(rx.try_recv().is_err());
        let hit = SymbolHit {
            name: "apple".into(),
            kind: 11,
            container: None,
            uri: "a.txt".into(),
            line: Some(2),
        };
        // The row of the previous text is on the screen and is not what was asked for.
        assert_eq!(enter(vec![hit.clone()], true), (true, 1));
        assert!(rx.try_recv().is_err());
        assert_eq!(enter(vec![hit], false), (false, 0));
        assert!(
            matches!(rx.try_recv(), Ok(ShellEvent::Ed(EdEvent::OpenFileAt(path, 2))) if path == "a.txt")
        );
    }
}
