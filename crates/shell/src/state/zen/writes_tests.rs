//! What the first letter does when the active chat is off the screen.

use super::*;
use crate::events::ZenEvent;
use crate::web::{own_keys, own_text};
use gpui::prelude::*;
use gpui::{TestAppContext, VisualTestContext, div};

fn at(row: u16) -> Place {
    let y = f32::from(row) * 500.0;
    let (x, w, h) = (0.0, 400.0, 480.0);
    Place { x, y, w, h }
}

fn snapshot(active: Option<&str>) -> serde_json::Value {
    let row = |id: &str| {
        serde_json::json!({"id": id, "name": id, "projectId": "p", "open": true,
            "lastOpened": 1, "createdAt": 1})
    };
    let rows = ["a", "b", "c"].map(row);
    serde_json::json!({"activeSessionId": active, "projects": [], "sessions": rows})
}

/// Three chats under each other, one on the screen. A page that is not there
/// had the keyboard: `gone`.
fn canvas(
    active: Option<&str>,
    cx: &mut TestAppContext,
    run: impl FnOnce(&mut RootView, &mut Window, &mut Context<RootView>),
) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let window = cx.add_empty_window();
    window.update(|window, cx| {
        root.update(cx, |root, cx| {
            root.zen.on = true;
            held::expect_first();
            root.apply(ShellEvent::Sessions(snapshot(active)), cx);
            held::leave();
            root.zen.size = (400.0, 500.0);
            root.zen.stand = ["a", "b", "c"]
                .map(str::to_owned)
                .into_iter()
                .zip((0..3).map(at))
                .collect();
            own_keys(&root.focus_handle, cx);
            let gone = cx.focus_handle();
            window.focus(&gone, cx);
            run(root, window, cx);
        });
    });
}

fn key(stroke: &str, text: Option<&str>) -> Keystroke {
    let mut stroke = Keystroke::parse(stroke).unwrap();
    stroke.key_char = text.map(str::to_owned);
    stroke
}

/// The key as the root of the window hears it.
fn press(root: &mut RootView, stroke: &Keystroke, window: &mut Window, cx: &mut Context<RootView>) {
    if !root.before_typing(stroke, window, cx) && root.focus_handle.is_focused(window) {
        held::root_key(stroke);
    }
}

#[gpui::test]
fn the_first_letter_brings_the_active_chat_and_stands_in_it(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, window, cx| {
        for letter in ["x", "y"] {
            press(root, &key(letter, Some(letter)), window, cx);
        }
        assert_eq!(held::waiting(), "xy");
        assert_eq!(held::chosen_since(0), Some(chat_view_of("c")));
        assert_eq!(root.zen.typing.as_deref(), Some("c"));
        assert!(at(2).shows_line(root.zen.scrolled(), 500.0));
    });
}

#[gpui::test]
fn a_shortcut_an_arrow_and_enter_leave_the_canvas_alone(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, window, cx| {
        for stroke in [
            "ctrl-b",
            "alt-x",
            "down",
            "enter",
            "tab",
            "backspace",
            "escape",
        ] {
            press(root, &key(stroke, None), window, cx);
        }
        assert_eq!(root.zen.scrolled(), 0.0);
        assert!(root.zen.typing.is_none() && !held::waits());
    });
}

#[gpui::test]
fn a_paste_comes_whole_and_follows_what_was_typed(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, window, cx| {
        cx.write_to_clipboard(gpui::ClipboardItem::new_string("one\r\n\ttwo".into()));
        press(root, &key("s", Some("s")), window, cx);
        press(root, &key("ctrl-v", None), window, cx);
        press(root, &key("e", Some("e")), window, cx);
        assert_eq!(held::waiting(), "sone\n\ttwoe");
        assert!(at(1).shows_line(root.zen.scrolled(), 500.0));
    });
}

#[gpui::test]
fn a_chat_whose_line_is_on_the_screen_does_not_move(cx: &mut TestAppContext) {
    canvas(Some("a"), cx, |root, window, cx| {
        root.zen.scroll_to(400.0);
        press(root, &key("x", Some("x")), window, cx);
        assert_eq!(root.zen.scrolled(), 400.0);
        assert_eq!(held::waiting(), "x");
    });
}

#[gpui::test]
fn without_an_active_chat_the_first_one_on_the_screen_takes_the_text(cx: &mut TestAppContext) {
    canvas(None, cx, |root, window, cx| {
        root.zen.scroll_to(500.0);
        press(root, &key("x", Some("x")), window, cx);
        assert_eq!(root.active_session().map(String::as_str), Some("b"));
        assert_eq!(held::waiting(), "x");
        assert_eq!(root.zen.scrolled(), 500.0);
    });
}

#[gpui::test]
fn text_for_a_chat_that_is_on_its_way_is_not_taken_over(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, window, cx| {
        let number = held::await_recipient();
        press(root, &key("x", Some("x")), window, cx);
        assert_eq!(root.zen.scrolled(), 0.0);
        held::recipient(number, Some("new"));
        assert_eq!(held::drafts(), ["new: x"]);
    });
}

/// It waits under a number of its own until the window has found the chat.
#[gpui::test]
fn text_without_a_key_brings_the_chat_too(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, _, cx| {
        let press = held::expect();
        held::type_in("", "x");
        root.apply(ShellEvent::Zen(ZenEvent::Writes(press)), cx);
        root.apply(ShellEvent::Chosen(press), cx);
        assert_eq!(held::waiting(), "x");
        assert!(at(2).shows_line(root.zen.scrolled(), 500.0));
    });
}

struct Canvas {
    root: gpui::FocusHandle,
    page: gpui::FocusHandle,
    drawn: bool,
}

impl Render for Canvas {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let page = self
            .drawn
            .then(|| div().track_focus(&self.page).size_full());
        let root = div().track_focus(&self.root).size_full();
        root.child(own_text(&self.root)).children(page)
    }
}

/// Dictation and the emoji panel: text without a key.
#[gpui::test]
fn the_window_hears_text_once_the_page_with_the_keyboard_is_off_the_screen(
    cx: &mut TestAppContext,
) {
    let (view, cx): (_, &mut VisualTestContext) = cx.add_window_view(|window, cx| {
        let (root, page) = (cx.focus_handle(), cx.focus_handle());
        own_keys(&root, cx);
        window.focus(&page, cx);
        let drawn = true;
        Canvas { root, page, drawn }
    });
    let number = held::await_recipient();
    cx.run_until_parked();
    cx.simulate_input("a");
    assert_eq!(held::waiting(), "", "the page has the keyboard");
    view.update(cx, |view, cx| {
        view.drawn = false;
        cx.notify();
    });
    cx.run_until_parked();
    view.update(cx, |_, cx| cx.notify());
    cx.run_until_parked();
    cx.simulate_input("b");
    assert_eq!(held::waiting(), "b");
    held::recipient(number, None);
}
