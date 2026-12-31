//! A drop and a nested shortcut must leave the first letter with the old chat.

use super::*;
use crate::ui::{focus_ring, session_tabs::session_tabs, sessions::row::session_row};
use crate::web::held;
use gpui::{Entity, TestAppContext, VisualTestContext, div, px};
use kamin_model::SessionsSnapshot;
use smol::channel::Receiver;

struct Chats {
    window: Entity<RootView>,
    snapshot: SessionsSnapshot,
    zen: bool,
    keys: String,
}

impl Render for Chats {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        let pane = div()
            .size_full()
            .flex()
            .flex_col()
            .capture_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, _| {
                if !held::root_key(&event.keystroke) {
                    this.keys.push_str(&event.keystroke.key);
                }
            }));
        let p = kamin_theme::current_palette();
        self.window.update(cx, |view, cx| {
            let pane = view.bind_mouse(pane.track_focus(&view.focus_handle), cx);
            if self.zen {
                let tabs = session_tabs(
                    &self.snapshot,
                    &[],
                    None,
                    None,
                    None,
                    440.,
                    false,
                    true,
                    false,
                    |_, _| {},
                    &view.tx,
                    p,
                    window,
                );
                pane.child(div().w(px(440.)).h(px(48.)).child(tabs))
            } else {
                pane.w(px(280.)).children(
                    self.snapshot
                        .sessions
                        .iter()
                        .map(|s| session_row(s, s.id == "a", m::SPACE_2, None, &view.tx, p)),
                )
            }
        })
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn open(
    cx: &mut TestAppContext,
    zen: bool,
) -> (Entity<Chats>, Receiver<ShellEvent>, &mut VisualTestContext) {
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let sessions = ["a", "b"].map(|id| {
        serde_json::json!({
            "id":id, "name":id, "projectId":"p", "open":true, "lastOpened":0, "createdAt":0,
            "pinned":!zen && id == "a"
        })
    });
    let snapshot = serde_json::from_value(serde_json::json!({
        "activeSessionId":"a", "sessions":sessions, "projects":[]
    }))
    .unwrap();
    let (chats, cx) = cx.add_window_view(|window, cx| {
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        let handle = root.read(cx).focus_handle.clone();
        window.focus(&handle, cx);
        Chats {
            window: root,
            snapshot,
            zen,
            keys: String::new(),
        }
    });
    draw(cx);
    (chats, rx, cx)
}

fn gesture(cx: &mut VisualTestContext, start: &'static str, end: &'static str, back: bool) {
    let at = cx.debug_bounds(start).expect(start).center();
    cx.simulate_mouse_move(at, None, Default::default());
    draw(cx);
    cx.simulate_mouse_down(at, MouseButton::Left, Default::default());
    draw(cx);
    // Showing the pin shortens the label. A real click holds the pointer
    // still, it does not move to the new centre of the shortened text.
    let target = if start == end {
        at
    } else {
        cx.debug_bounds(end).expect(end).center()
    };
    cx.simulate_mouse_move(target, MouseButton::Left, Default::default());
    draw(cx);
    if back {
        cx.simulate_mouse_move(at, MouseButton::Left, Default::default());
        draw(cx);
    }
    cx.simulate_mouse_up(
        if back { at } else { target },
        MouseButton::Left,
        Default::default(),
    );
}

fn check_drop(cx: &mut TestAppContext, zen: bool, back: bool) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (chats, rx, cx) = open(cx, zen);
    let (start, end) = if zen {
        ("chat-tab:a", "chat-tab:b")
    } else {
        ("session-pin:a", "session-label:b")
    };
    gesture(cx, start, end, back);
    // Before the host even sees the queued press, the keys must still pass.
    cx.simulate_keystrokes("x");
    assert_eq!(chats.read_with(cx, |view, _| view.keys.clone()), "x");
    let (mut source, mut target, mut ended) = (false, false, false);
    for event in std::iter::from_fn(|| rx.try_recv().ok()) {
        match event {
            ShellEvent::ChipPress(id, ..) => source = id == "a",
            ShellEvent::ChipDragOver(id) => target |= id == "b",
            ShellEvent::GestureEnded => ended = true,
            ShellEvent::ActivateSession(_) | ShellEvent::Chosen(_) | ShellEvent::PressReleased => {
                panic!("a drop chose a chat")
            }
            _ => {}
        }
    }
    assert_eq!((source, target, ended), (zen, zen, true));
}

#[gpui::test]
fn dragging_a_zen_tab_to_its_neighbour_keeps_the_keyboard(cx: &mut TestAppContext) {
    check_drop(cx, true, false);
}

#[gpui::test]
fn pressing_a_pin_and_releasing_on_another_chat_keeps_the_keyboard(cx: &mut TestAppContext) {
    check_drop(cx, false, false);
}

#[gpui::test]
fn dragging_back_to_the_original_tab_is_still_a_drag(cx: &mut TestAppContext) {
    check_drop(cx, true, true);
}

#[gpui::test]
fn a_click_takes_the_keyboard_before_the_queue_is_read(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    for (zen, target) in [(true, "chat-tab:b"), (false, "session-label:b")] {
        let (_chats, rx, cx) = open(cx, zen);
        gesture(cx, target, target, false);
        assert!(held::waits(), "no immediate keyboard transfer for {target}");
        let (mut requests, mut choices) = (0, 0);
        for event in std::iter::from_fn(|| rx.try_recv().ok()) {
            match event {
                ShellEvent::ActivateSession(id) => {
                    assert!(!zen && id == "b");
                    requests += 1;
                }
                ShellEvent::PressReleased => {
                    assert!(zen);
                    requests += 1;
                }
                ShellEvent::Chosen(press) => {
                    held::decided(press, None);
                    choices += 1;
                }
                _ => {}
            }
        }
        assert_eq!((requests, choices), (1, 1));
        assert!(!held::waits());
    }
}
