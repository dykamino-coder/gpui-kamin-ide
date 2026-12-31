//! The session menu can lead to an inline name or a question. Return once,
//! after the last of them closes. A press elsewhere keeps its own destination.
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::state::model::RootView;
use crate::web;

const CONSOLE: &str = "claudeBridgeConsoleView";

#[derive(Debug, Default)]
pub(super) struct SessionKeys {
    console: bool,
    pub(super) from_row: bool,
    resume: Option<String>,
}

impl RootView {
    /// Capture before blur, not on release or inside the menu it opened.
    pub(super) fn before_session_press(&mut self) {
        if self.session_menu.is_none() && self.renaming_session.is_none() && self.modal.is_none() {
            self.session_select.keys.console =
                web::is_visible(CONSOLE) && web::modal::keyboard_view().as_deref() == Some(CONSOLE);
            self.session_select.keys.resume = None;
        }
    }

    pub(super) fn close_session_menu(&mut self) {
        // A host reply can arrive after a click elsewhere dismissed the menu.
        if self.session_menu.take().is_some() {
            self.resume_session_after_close();
        }
    }

    pub(super) fn resume_session_after_close(&mut self) -> bool {
        if self.cz.customize_open {
            return false;
        }
        let active = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.clone());
        self.session_select.keys.resume = active;
        self.session_select.keys.resume.is_some()
    }

    pub(super) fn return_session_keys(&mut self) {
        let Some((view, chat)) = self.take_session_return(web::is_visible) else {
            return;
        };
        self.modal_focus_return = None;
        let id = serde_json::Value::from(chat);
        web::execute_script(
            &view,
            &format!("window.dispatchEvent(new CustomEvent('kamin-resume-chat',{{detail:{id}}}))"),
        );
        self.pending_keyboard_view = Some(view);
    }

    fn take_session_return(&mut self, visible: impl Fn(&str) -> bool) -> Option<(String, String)> {
        if self.modal.is_some() || self.renaming_session.is_some() {
            return None;
        }
        let chat = self.session_select.keys.resume.take()?;
        if self.pending_keyboard_view.is_some()
            || self.cz.customize_open
            || self.page_windows.open()
            || self
                .sessions
                .as_ref()
                .and_then(|s| s.active_session_id.as_ref())
                != Some(&chat)
            || !crate::overlay::diag_states::open_overlays(self).is_empty()
        {
            return None;
        }
        let view = if self.zen_shown() {
            let view = chat_view_of(&chat);
            if !visible(&view) {
                self.zen_renamed();
                return None;
            }
            view
        } else if self.session_select.keys.console && visible(CONSOLE) {
            CONSOLE.to_owned()
        } else if visible(CHAT_VIEW_ID) {
            CHAT_VIEW_ID.to_owned()
        } else {
            return None;
        };
        Some((view, chat))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_link::ShellEvent;
    use crate::ui::context_menu::SessionMenuData;
    use gpui::{AppContext as _, Entity, TestAppContext};
    use serde_json::json;

    fn root(cx: &mut TestAppContext) -> Entity<RootView> {
        cx.update(crate::startup::configure);
        let (tx, _rx) = smol::channel::unbounded();
        cx.new(|cx| {
            let mut view = RootView::initial_state(tx, cx);
            view.session_select.store.waiting = false;
            view.sessions = Some(
                serde_json::from_value(json!({
                    "projects": [{"id":"p", "folderPath":null, "createdAt":1}],
                    "sessions": [{"id":"a","name":"A","projectId":"p","lastOpened":1,"createdAt":1,
                        "pinned":false,"color":"#89b4fa","open":true}],
                    "activeSessionId":"a"
                }))
                .unwrap(),
            );
            view
        })
    }

    fn menu() -> ShellEvent {
        let data = SessionMenuData {
            id: "b".into(),
            name: "B".into(),
            open: true,
            pinned: false,
            color: None,
        };
        ShellEvent::OpenSessionMenu(data, 2., 3.)
    }

    #[gpui::test]
    fn session_menu_returns_to_the_active_writer_once(cx: &mut TestAppContext) {
        root(cx).update(cx, |r, cx| {
            r.zen.on = false;
            for (console, shown, want) in [
                (false, true, CHAT_VIEW_ID),
                (true, true, CONSOLE),
                (true, false, CHAT_VIEW_ID),
            ] {
                r.session_select.keys.console = console;
                r.apply_sessions(menu(), cx);
                r.apply_sessions(ShellEvent::CloseSessionMenu, cx);
                assert_eq!(
                    r.take_session_return(|id| shown || id != CONSOLE),
                    Some((want.into(), "a".into()))
                );
                assert_eq!(r.take_session_return(|_| true), None);
            }
            r.zen.on = true;
            r.leave_rename("a");
            assert_eq!(
                r.take_session_return(|_| true),
                Some((chat_view_of("a"), "a".into()))
            );
        });
    }

    #[gpui::test]
    fn question_keeps_keys_and_a_new_choice_cancels_the_return(cx: &mut TestAppContext) {
        root(cx).update(cx, |r, cx| {
            r.zen.on = false;
            r.layout.sidebar_visible = false;
            r.apply_sessions(ShellEvent::BeginRename("a".into()), cx);
            assert!(r.modal.is_some());
            assert_eq!(r.take_session_return(|_| true), None);
            r.cancel_modal();
            assert_eq!(
                r.take_session_return(|_| true),
                Some((CHAT_VIEW_ID.into(), "a".into()))
            );
            r.apply_sessions(menu(), cx);
            r.press_outside(9000., 9000.);
            r.apply_sessions(ShellEvent::CloseSessionMenu, cx);
            assert_eq!(r.take_session_return(|_| true), None);
            r.leave_rename("a");
            r.sessions.as_mut().unwrap().active_session_id = Some("b".into());
            assert_eq!(r.take_session_return(|_| true), None);
            r.session_select.keys.from_row = true;
            r.leave_rename("b");
            assert_eq!(r.modal_focus_return.as_deref(), Some("srow:b"));
            assert_eq!(r.take_session_return(|_| true), None);
        });
    }
}
