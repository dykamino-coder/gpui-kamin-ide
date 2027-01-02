//! The menu of a chat: its colour, name, pin, sleep and removal. A press beside
//! it or Escape closes it (`state::popovers`).

pub use crate::ui::ctxmenu::colors::resolve_session_color;
use crate::ui::ctxmenu::items::{colors, rpc_then_close};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::sessions::status_dot::working;
use crate::ui::tabs::chip_action::{close_unpinned, put_to_sleep};
use gpui::{AnyElement, prelude::*};
use kamin_model::Session;
use serde_json::json;
use smol::channel::Sender;

use crate::host_link::ShellEvent;
use crate::ui::modal::{Modal, ModalAction};

/// Снимок сессии для меню (не держим ссылку на снапшот).
#[derive(Clone)]
pub struct SessionMenuData {
    pub id: String,
    pub name: String,
    pub open: bool,
    pub pinned: bool,
    pub color: Option<String>,
}

/// Открытое меню: данные + позиция клика.
#[derive(Clone)]
pub struct SessionMenu {
    pub data: SessionMenuData,
    pub x: f32,
    pub y: f32,
}

/// What "Close all unpinned" closes: how many chats, and how many of them work.
#[derive(Clone, Copy, Default)]
pub struct Unpinned {
    chats: usize,
    working: usize,
}

impl Unpinned {
    pub(crate) fn of(sessions: &[Session]) -> Self {
        let closes = || sessions.iter().filter(|s| s.open && !s.pinned);
        Self {
            chats: closes().count(),
            working: closes().filter(|s| working(s)).count(),
        }
    }

    /// Asked before many are closed; one chat is closed at once.
    fn question(self) -> Option<Modal> {
        let Self { chats, working } = self;
        let work = match working {
            0 => "No agent is working in them.".to_owned(),
            1 => "An agent is working in one of them, and its work ends.".to_owned(),
            _ => format!("Agents are working in {working} of them, and their work ends."),
        };
        (chats > 1).then(|| Modal {
            title: format!("Close {chats} chats?").into(),
            body: format!("{work} Pinned chats stay open.").into(),
            confirm_label: "Close all".into(),
            danger: working > 0,
            ..Modal::of(ModalAction::CloseUnpinned)
        })
    }
}

pub fn session_menu(menu: &SessionMenu, closes: Unpinned, tx: &Sender<ShellEvent>) -> AnyElement {
    let s = &menu.data;
    let list = Menu::new("session-menu");
    let call = |method: &'static str, args: Vec<serde_json::Value>| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| rpc_then_close(&tx, method, args.clone())
    };
    let mut rows = vec![colors(s, tx, list.p), list.rule()];
    rows.push(list.item("mi-rename", "Rename").icon("square-pen").press({
        let (tx, id) = (tx.clone(), s.id.clone());
        move |_, _| {
            // BeginRename also closes this menu. Return only when editing ends.
            let _ = tx.try_send(ShellEvent::BeginRename(id.clone()));
        }
    }));
    if s.open {
        let args = vec![json!("claude-bridge.regenerateTitle"), json!(s.id)];
        let row = list.item("mi-autorename", "Auto-rename from chat");
        rows.push(
            row.icon("sparkles")
                .press(call("kamin:command:execute", args)),
        );
    }
    let pin = if s.pinned {
        "Unpin from top bar"
    } else {
        "Pin to top bar"
    };
    let args = vec![json!(s.id), json!(!s.pinned)];
    let row = list.item("mi-pin", pin).icon("pin");
    rows.push(row.press(call("kamin:sessions:setPinned", args)));
    if s.open {
        let row = list.item("mi-deact", "Deactivate (free memory)");
        let (tx, id) = (tx.clone(), s.id.clone());
        rows.push(row.icon("power").press(move |_, _| {
            let _ = tx.try_send(ShellEvent::CloseSessionMenu);
            put_to_sleep(&tx, &id);
        }));
    }
    if s.open || s.pinned {
        let row = list
            .item("mi-close-unpinned", "Close all unpinned")
            .icon("x")
            .off(closes.chats == 0);
        let tx = tx.clone();
        rows.push(row.press(move |_, _| {
            let _ = tx.try_send(ShellEvent::CloseSessionMenu);
            match closes.question() {
                Some(question) => {
                    let _ = tx.try_send(ShellEvent::OpenModal(question));
                }
                None => close_unpinned(&tx),
            }
        }));
    }
    rows.push(list.rule());
    let row = list.item("mi-del", "Delete").red().icon("trash-2");
    rows.push(row.press({
        let (tx, id, name) = (tx.clone(), s.id.clone(), s.name.clone());
        move |_, _| {
            let _ = tx.try_send(ShellEvent::CloseSessionMenu);
            let body =
                format!("Session <strong>{name}</strong> will be removed. This cannot be undone.");
            let _ = tx.try_send(ShellEvent::OpenModal(Modal {
                title: "Delete session?".into(),
                body: body.into(),
                confirm_label: "Delete".into(),
                danger: true,
                ..Modal::of(ModalAction::DeleteSession(id.clone()))
            }));
        }
    }));
    let place = Place::pointer(menu.x, menu.y);
    list.sheet(place, 270.0, rows).into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::webview_documents::CHAT_VIEW_ID;
    use crate::{root::RootView, ui::focus_ring, web::held};
    use gpui::{Context, Render, TestAppContext, Window};

    struct Shown(SessionMenu, Unpinned, Sender<ShellEvent>);

    impl Render for Shown {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            focus_ring::begin_frame(window, cx);
            session_menu(&self.0, self.1, &self.2)
        }
    }

    /// The letters come before the program has handled the press.
    #[gpui::test]
    fn letters_after_the_menu_closed_the_chat_are_for_the_next_one(cx: &mut TestAppContext) {
        let _scope = focus_ring::test_scope::isolate(cx);
        cx.update(crate::startup::configure);
        held::expect_first();
        for (n, row) in ["mi-deact", "mi-close-unpinned"].into_iter().enumerate() {
            let (tx, rx) = smol::channel::unbounded();
            let root = cx.new(|cx| RootView::initial_state(tx.clone(), cx));
            let list = |active: &str, open: &[&str]| {
                let chat = |id: &&str| {
                    json!({ "id": id, "name": id, "projectId": "p", "open": true,
                        "pinned": *id == "b", "createdAt": 1, "lastOpened": 1 })
                };
                let sessions: Vec<_> = open.iter().map(chat).collect();
                json!({ "projects": [], "sessions": sessions, "activeSessionId": active })
            };
            root.update(cx, |root, cx| {
                root.apply(ShellEvent::Sessions(list("a", &["a", "b"])), cx);
            });
            let data = SessionMenuData {
                id: "a".into(),
                name: "a".into(),
                open: true,
                pinned: false,
                color: None,
            };
            let menu = SessionMenu {
                data,
                x: 20.0,
                y: 20.0,
            };
            let closes = Unpinned {
                chats: 1,
                working: 0,
            };
            let (_, window) = cx.add_window_view(|_, _| Shown(menu, closes, tx));
            for _ in 0..20 {
                window.update(|window, cx| window.draw(cx).clear(cx));
                if focus_ring::focused_id().as_deref() == Some(row) {
                    break;
                }
                window.update(|window, cx| window.focus_next(cx));
            }
            assert_eq!(focus_ring::focused_id().as_deref(), Some(row));
            window.simulate_keystrokes("enter");
            held::type_in(CHAT_VIEW_ID, "for b");
            let mut closing = None;
            root.update(cx, |root, cx| {
                while let Ok(event) = rx.try_recv() {
                    if let ShellEvent::HostRpc(method, args, _) = &event {
                        closing = root.await_recipient(method, args);
                    } else {
                        root.apply(event, cx);
                    }
                }
                held::type_in(CHAT_VIEW_ID, ", all of it");
                root.apply(ShellEvent::Sessions(list("b", &["b"])), cx);
                root.accept_recipient(closing.expect("the chat in front"), Some("b"));
            });
            held::leave();
            let all = vec!["for b, all of it"; n + 1].join("\n");
            assert_eq!(held::drafts(), [format!("b: {all}")], "{row}");
        }
    }

    #[test]
    fn many_chats_are_closed_after_a_question_and_one_at_once() {
        let chat = |id: &str, open: bool, pinned: bool, works: bool| -> Session {
            serde_json::from_value(json!({
                "id": id, "name": id, "projectId": "p", "open": open, "pinned": pinned,
                "createdAt": 1, "lastOpened": 1,
                "metadata": { "bridgeWorking": works },
            }))
            .expect("a session")
        };
        let mut all = vec![
            chat("pinned", true, true, true),
            chat("asleep", false, false, false),
        ];
        assert_eq!(Unpinned::of(&all).chats, 0);
        all.push(chat("one", true, false, true));
        assert!(Unpinned::of(&all).question().is_none());
        all.push(chat("two", true, false, false));
        let asked = Unpinned::of(&all).question().expect("two chats");
        assert_eq!(asked.title, "Close 2 chats?");
        assert!(asked.body.starts_with("An agent is working in one of them"));
        assert!(asked.danger && asked.default_button() == "modal-confirm");
    }
}
