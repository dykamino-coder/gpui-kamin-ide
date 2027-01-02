//! The real strip uses the first layout for both its drawing and its hit targets.

use super::{chip_style::TABS, room::in_room};
use crate::host_link::ShellEvent;
use crate::ui::{
    focus_ring,
    session_tabs::{Tx, session_tabs},
};
use gpui::{MouseButton, TestAppContext, VisualTestContext, Window, prelude::*, px};
use kamin_model::SessionsSnapshot;

struct Strip {
    tx: Tx,
    active: &'static str,
    zen: bool,
    asleep: bool,
}

impl Render for Strip {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        let chats = ["a", "b", "c", "d"].map(|id| {
            serde_json::json!({
                "id": id, "name": match id {
                    "c" => "Beta",
                    "d" => "Documentation review with a much longer name",
                    _ => "Session 52",
                },
                "open": id != "a" || !self.asleep, "projectId": "p", "lastOpened": 1, "createdAt": 1,
                "pinned": id == "a", "color": "#89b4fa",
            })
        });
        let snapshot: SessionsSnapshot = serde_json::from_value(serde_json::json!({
            "sessions": chats,
            "projects": [{"id": "p", "folderPath": "C:/Example", "createdAt": 0}],
            "activeSessionId": self.active
        }))
        .unwrap();
        let (tx, zen) = (self.tx.clone(), self.zen);
        TABS.around(in_room(move |width, window, _| {
            let list = tx.clone();
            session_tabs(
                &snapshot,
                &[],
                None,
                None,
                None,
                width,
                false,
                zen,
                false,
                move |x, y| {
                    let _ = list.try_send(ShellEvent::ToggleTabsOverflow(x, y));
                },
                &tx,
                kamin_theme::current_palette(),
                window,
            )
        }))
        .w(px(380.))
        .h(px(48.))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn selection_and_keyboard_navigation_keep_the_first_layout(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (strip, cx) = cx.add_window_view(|_, _| Strip {
        tx,
        active: "a",
        zen: false,
        asleep: false,
    });
    draw(cx);
    let bounds = |cx: &mut VisualTestContext, last: &'static str| {
        ["chat-tab:a", last, "hidden-tabs"].map(|id| cx.debug_bounds(id).expect(id))
    };
    let first = bounds(cx, "chat-tab:b");
    for (active, zen) in [
        ("b", false),
        ("d", false),
        ("c", false),
        ("a", true),
        ("d", true),
        ("a", false),
    ] {
        strip.update(cx, |strip, cx| {
            strip.active = active;
            strip.zen = zen;
            cx.notify();
        });
        draw(cx);
        let slot = match (active, zen) {
            ("d", false) => "chat-tab:d",
            ("c", false) => "chat-tab:c",
            _ => "chat-tab:b",
        };
        assert_eq!(bounds(cx, slot), first);
    }
    for (id, key) in [("chip:a", "space"), ("tabs-overflow", "enter")] {
        for _ in 0..8 {
            if focus_ring::focused_id().as_deref() == Some(id) {
                break;
            }
            cx.update(|window, cx| window.focus_next(cx));
            draw(cx);
        }
        assert_eq!(focus_ring::focused_id().as_deref(), Some(id));
        cx.simulate_keystrokes(key);
        let mut events = std::iter::from_fn(|| rx.try_recv().ok());
        assert!(events.any(|event| match event {
            ShellEvent::ActivateSession(id) => key == "space" && id == "a",
            ShellEvent::ToggleTabsOverflow(..) => key == "enter",
            _ => false,
        }));
        draw(cx);
        assert_eq!(bounds(cx, "chat-tab:b"), first);
    }
}

#[gpui::test]
fn nested_actions_do_not_choose_the_chat_on_release(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Strip {
        tx,
        active: "a",
        zen: false,
        asleep: false,
    });
    draw(cx);
    for (target, pin) in [("tab-pin:a", true), ("tabdc-a", false)] {
        let at = cx.debug_bounds(target).expect(target).center();
        cx.simulate_mouse_move(at, None, Default::default());
        draw(cx);
        cx.simulate_click(at, Default::default());
        let mut took = false;
        for event in std::iter::from_fn(|| rx.try_recv().ok()) {
            match event {
                ShellEvent::LocalSessionPinned(id, false) => took = pin && id == "a",
                ShellEvent::LocalSessionClosed(id) => took = !pin && id == "a",
                // Closing it decides whose the next letters are; a pin does not.
                ShellEvent::Chosen(_) if !pin => {}
                ShellEvent::ChipPress(..)
                | ShellEvent::PressReleased
                | ShellEvent::Chosen(_)
                | ShellEvent::BeginRename(_)
                | ShellEvent::ActivateSession(_) => panic!("{target} also acted on the tab"),
                _ => {}
            }
        }
        assert!(took, "{target}");
    }
    // Pressed by mistake, the button lets the person move away.
    let at = cx.debug_bounds("tabdc-a").unwrap().center();
    let away = cx.debug_bounds("chat-tab:b").unwrap().center();
    cx.simulate_mouse_down(at, MouseButton::Left, Default::default());
    cx.simulate_mouse_move(away, Some(MouseButton::Left), Default::default());
    cx.simulate_mouse_up(away, MouseButton::Left, Default::default());
    assert!(!std::iter::from_fn(|| rx.try_recv().ok()).any(|event| {
        matches!(
            event,
            ShellEvent::LocalSessionClosed(_)
                | ShellEvent::ChipPress(..)
                | ShellEvent::Chosen(_)
                | ShellEvent::ActivateSession(_)
        )
    }));
    let at = cx.debug_bounds("chat-tab:b").unwrap().center();
    cx.simulate_mouse_down(at, MouseButton::Right, Default::default());
    cx.simulate_mouse_up(at, MouseButton::Right, Default::default());
    assert!(
        std::iter::from_fn(|| rx.try_recv().ok()).any(|event| {
            matches!(event, ShellEvent::OpenSessionMenu(data, ..) if data.id == "b")
        })
    );
}

#[gpui::test]
fn the_sign_of_a_tab_tells_what_becomes_of_it(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    for (pinned, open, sign) in [
        (true, true, "unplug"),
        (true, false, "x"),
        (false, true, "x"),
    ] {
        let chat = serde_json::from_value(serde_json::json!({
            "id": "a", "name": "A", "projectId": "p", "lastOpened": 1, "createdAt": 1,
            "pinned": pinned, "open": open
        }));
        assert_eq!(super::chip_action::sign(&chat.unwrap()).0, sign);
    }
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Strip {
        tx,
        active: "b",
        zen: false,
        asleep: true,
    });
    draw(cx);
    let at = cx.debug_bounds("tabdc-a").unwrap().center();
    cx.simulate_mouse_move(at, None, Default::default());
    draw(cx);
    // The second click of a double click was meant for the plug before it.
    for (click_count, leaves) in [(2, false), (1, true)] {
        cx.simulate_event(gpui::MouseDownEvent {
            button: MouseButton::Left,
            position: at,
            click_count,
            ..Default::default()
        });
        cx.simulate_event(gpui::MouseUpEvent {
            button: MouseButton::Left,
            position: at,
            click_count,
            ..Default::default()
        });
        let mut unpinned = false;
        for event in std::iter::from_fn(|| rx.try_recv().ok()) {
            match event {
                ShellEvent::LocalSessionPinned(id, false) => unpinned = id == "a",
                ShellEvent::LocalSessionClosed(_) | ShellEvent::ActivateSession(_) => {
                    panic!("the chat itself was touched")
                }
                _ => {}
            }
        }
        assert_eq!(unpinned, leaves, "click {click_count}");
    }
}
