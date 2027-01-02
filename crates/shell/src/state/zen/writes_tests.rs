//! What the first letter does when the active chat is off the screen.

use super::*;
use crate::web::{own_keys, own_text};
use gpui::prelude::*;
use gpui::{TestAppContext, VisualTestContext, div};

type Queue = smol::channel::Receiver<ShellEvent>;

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
    run: impl FnOnce(&mut RootView, &Queue, &mut Window, &mut Context<RootView>),
) {
    // A tab that another test has given the keyboard would take the letters.
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(gpui_component::init);
    let (tx, rx) = smol::channel::unbounded();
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
            run(root, &rx, window, cx);
        });
    });
}

fn key(stroke: &'static str, text: Option<&str>) -> Keystroke {
    let mut stroke = Keystroke::parse(stroke).unwrap();
    stroke.key_char = text.map(str::to_owned);
    stroke
}

/// The key as the root of the window hears it.
fn press(root: &mut RootView, stroke: &Keystroke, window: &mut Window, cx: &mut Context<RootView>) {
    let event = KeyDownEvent {
        keystroke: stroke.clone(),
        is_held: false,
        prefer_character_input: false,
    };
    if !root.before_typing(&event, window, cx) && root.focus_handle.is_focused(window) {
        held::root_key(stroke);
    }
}

fn letter(root: &mut RootView, it: &'static str, window: &mut Window, cx: &mut Context<RootView>) {
    press(root, &key(it, Some(it)), window, cx);
}

fn paste(root: &mut RootView, it: &str, window: &mut Window, cx: &mut Context<RootView>) {
    cx.write_to_clipboard(gpui::ClipboardItem::new_string(it.into()));
    press(root, &key("ctrl-v", None), window, cx);
}

/// Text without a key, as `ime.rs` hands it over.
fn dictate(root: &mut RootView, text: &str) {
    root.zen_calls();
    held::type_in("", text);
}

/// A press on a chat in the strip.
fn choose(root: &mut RootView, chat: &str, window: &mut Window, cx: &mut Context<RootView>) {
    let event = ShellEvent::ActivateSession(chat.into());
    crate::ui::sessions::choose::choose(&root.tx.clone(), chat, event, window, cx);
}

/// What the window has been told so far is handled, in its order.
fn drain(root: &mut RootView, rx: &Queue, cx: &mut Context<RootView>) {
    while let Ok(event) = rx.try_recv() {
        root.apply(event, cx);
    }
}
#[gpui::test]
fn the_first_letter_brings_the_active_chat_and_stands_in_it(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, window, cx| {
        for letter in ["x", "y"] {
            self::letter(root, letter, window, cx);
        }
        drain(root, rx, cx);
        assert_eq!(held::waiting(), "xy");
        assert_eq!(held::meant_for(), Some(chat_view_of("c")));
        assert_eq!(root.zen.typing.as_deref(), Some("c"));
        assert!(at(2).shows_line(root.zen.scrolled(), 500.0, FIELD));
    });
}

#[gpui::test]
fn a_shortcut_and_an_arrow_leave_the_canvas_alone(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, window, cx| {
        for stroke in ["ctrl-b", "alt-x", "down", "tab", "backspace", "escape"] {
            press(root, &key(stroke, None), window, cx);
        }
        drain(root, rx, cx);
        assert_eq!(root.zen.scrolled(), 0.0);
        assert!(root.zen.typing.is_none() && !held::waits());
    });
}

/// The first Enter shows the chat, however long it is held. It sends nothing.
#[gpui::test]
fn an_enter_shows_the_chat_that_is_off_the_screen_and_is_over(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, window, cx| {
        let mut enter = KeyDownEvent {
            keystroke: key("enter", None),
            is_held: false,
            prefer_character_input: false,
        };
        assert!(root.before_typing(&enter, window, cx));
        drain(root, rx, cx);
        assert!(at(2).shows_line(root.zen.scrolled(), 500.0, FIELD));
        assert_eq!(held::waiting(), "", "nothing is left of it");
        enter.is_held = true;
        assert!(root.before_typing(&enter, window, cx), "still down");
        enter.is_held = false;
        assert!(
            !root.before_typing(&enter, window, cx),
            "the next one goes on"
        );
        root.zen.scroll_to(0.0);
        enter.keystroke.modifiers.shift = true;
        assert!(
            !root.before_typing(&enter, window, cx),
            "a new line is text"
        );
    });
}

#[gpui::test]
fn a_paste_comes_whole_and_follows_what_was_typed(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, rx, window, cx| {
        letter(root, "s", window, cx);
        paste(root, "one\r\n\ttwo", window, cx);
        letter(root, "e", window, cx);
        drain(root, rx, cx);
        assert_eq!(held::waiting(), "sone\n\ttwoe");
        assert!(at(1).shows_line(root.zen.scrolled(), 500.0, FIELD));
    });
}

#[gpui::test]
fn a_chat_whose_line_is_on_the_screen_does_not_move(cx: &mut TestAppContext) {
    canvas(Some("a"), cx, |root, rx, window, cx| {
        root.zen.scroll_to(300.0);
        letter(root, "x", window, cx);
        drain(root, rx, cx);
        assert_eq!(root.zen.scrolled(), 300.0);
        assert_eq!(held::waiting(), "x");
    });
}

#[gpui::test]
fn without_an_active_chat_the_first_one_on_the_screen_takes_the_text(cx: &mut TestAppContext) {
    canvas(None, cx, |root, rx, window, cx| {
        root.zen.scroll_to(500.0);
        letter(root, "x", window, cx);
        drain(root, rx, cx);
        assert_eq!(root.active_session().map(String::as_str), Some("b"));
        assert_eq!(held::waiting(), "x");
        assert_eq!(root.zen.scrolled(), 500.0);
    });
}

#[gpui::test]
fn text_for_a_chat_that_is_on_its_way_is_not_taken_over(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, window, cx| {
        let number = held::await_recipient();
        letter(root, "x", window, cx);
        drain(root, rx, cx);
        assert_eq!(root.zen.scrolled(), 0.0);
        held::recipient(number, Some("new"));
        assert_eq!(held::drafts(), ["new: x"]);
    });
}

#[gpui::test]
fn text_without_a_key_brings_the_chat_too(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, _, cx| {
        dictate(root, "x");
        drain(root, rx, cx);
        assert_eq!(held::waiting(), "x");
        assert!(at(2).shows_line(root.zen.scrolled(), 500.0, FIELD));
    });
}

/// A page just past the edge is drawn, and hears the text by itself.
#[gpui::test]
fn a_page_past_the_edge_that_hears_text_is_shown(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, _, _, cx| {
        let wrote = |chat: &str| ShellEvent::Zen(ZenEvent::WritesIn(chat_view_of(chat)));
        root.apply(wrote("a"), cx);
        assert_eq!(root.zen.scrolled(), 0.0);
        root.apply(wrote("b"), cx);
        assert!(at(1).shows_line(root.zen.scrolled(), 500.0, FIELD));
    });
}

/// Letters, dictation and a paste go one way: each is for the chat that was
/// chosen when it came, whenever the window gets to it.
#[gpui::test]
fn what_comes_after_a_choice_is_for_the_chosen_chat(cx: &mut TestAppContext) {
    canvas(Some("a"), cx, |root, rx, window, cx| {
        letter(root, "a", window, cx);
        drain(root, rx, cx);
        choose(root, "c", window, cx);
        paste(root, "b", window, cx);
        letter(root, "d", window, cx);
        drain(root, rx, cx);
        assert_eq!(held::waiting(), "bd");
        assert_eq!(held::drafts(), ["a: a"]);
    });
}

#[gpui::test]
fn what_came_before_a_choice_stays_with_the_chat_before(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, rx, window, cx| {
        dictate(root, "x");
        choose(root, "c", window, cx);
        letter(root, "y", window, cx);
        drain(root, rx, cx);
        assert_eq!(held::drafts(), ["b: x"]);
        assert_eq!(held::waiting(), "y");
    });
}

#[gpui::test]
fn a_letter_and_a_paste_before_a_choice_stay_there_too(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, rx, window, cx| {
        letter(root, "x", window, cx);
        paste(root, "z", window, cx);
        choose(root, "c", window, cx);
        drain(root, rx, cx);
        assert_eq!(held::drafts(), ["b: xz"]);
    });
}

/// The press chose no chat, and another one follows before it is handled.
#[gpui::test]
fn text_after_a_press_that_chose_nothing_is_for_the_active_chat(cx: &mut TestAppContext) {
    canvas(Some("b"), cx, |root, rx, window, cx| {
        let press = held::expect();
        letter(root, "x", window, cx);
        let _ = root.tx.try_send(ShellEvent::Chosen(press));
        choose(root, "c", window, cx);
        drain(root, rx, cx);
        assert_eq!(held::drafts(), ["b: x"]);
    });
}

#[gpui::test]
fn an_enter_before_the_canvas_stands_calls_no_chat(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |_, _, _, _| {
        held::begin(&chat_view_of("c"), "c");
        held::type_in("", "\r\r");
        assert!(!held::written());
        held::type_in("", "x");
        assert!(held::written());
    });
}

#[test]
fn a_card_higher_than_the_window_shows_its_line() {
    let (x, y, w, h) = (0.0, 8.0, 400.0, 768.0);
    let tall = Place { x, y, w, h };
    for from in [0.0, 100.0, 900.0] {
        let to = tall.to_line(from, 600.0, 8.0);
        assert!(tall.shows_line(to, 600.0, PROMPT), "from {from} to {to}");
    }
    assert_eq!(
        at(2).to_line(0.0, 500.0, 8.0),
        at(2).reveal(0.0, 500.0, 8.0)
    );
}
struct Canvas {
    root: gpui::FocusHandle,
    page: Option<gpui::FocusHandle>,
    drawn: bool,
}

impl Render for Canvas {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::state::frame::focus::keep_keys(&self.root, window, cx);
        let page = self.page.as_ref().filter(|_| self.drawn);
        let page = page.map(|page| div().track_focus(page).size_full());
        let root = div().track_focus(&self.root).size_full();
        root.child(own_text(&self.root, false)).children(page)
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
        let (page, drawn) = (Some(page), true);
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
    // Its chat is closed: nothing is left of the page.
    view.update(cx, |view, cx| {
        view.page = None;
        cx.notify();
    });
    cx.run_until_parked();
    view.update(cx, |_, cx| cx.notify());
    cx.run_until_parked();
    cx.simulate_input("c");
    assert_eq!(held::waiting(), "bc");
    held::recipient(number, None);
}

/// The page of the pressed chat is there and has the keyboard, but the press is
/// not handled, or the page has not said yet that it takes keys.
#[gpui::test]
fn a_paste_into_a_page_that_is_not_ready_waits_among_the_letters(cx: &mut TestAppContext) {
    canvas(Some("a"), cx, |root, rx, window, cx| {
        let page = chat_view_of("b");
        cx.write_to_clipboard(gpui::ClipboardItem::new_string("y".into()));
        choose(root, "b", window, cx);
        held::type_in(&page, "x");
        assert!(paste_waits(&page, cx), "the press is not handled");
        held::type_in(&page, "z");
        drain(root, rx, cx);
        assert_eq!(held::waiting(), "xyz");
        assert!(paste_waits(&page, cx), "the page has not answered");
        held::type_in(&page, "!");
        assert_eq!(held::waiting(), "xyzy!");
    });
}

/// A canvas lower than what one writes in, and a chat at its very end: the
/// second Enter always goes on, although the line is still not all there.
#[gpui::test]
fn an_enter_waits_only_while_the_canvas_can_move(cx: &mut TestAppContext) {
    canvas(Some("c"), cx, |root, rx, window, cx| {
        let mut enter = |root: &mut RootView, cx: &mut Context<RootView>| {
            let event = KeyDownEvent {
                keystroke: key("enter", None),
                is_held: false,
                prefer_character_input: false,
            };
            let taken = root.before_typing(&event, window, cx);
            drain(root, rx, cx);
            taken
        };
        for console in [false, true] {
            root.zen.console = console;
            for height in [120.0, 60.0, 500.0] {
                root.zen.size.1 = height;
                root.zen.scroll_to(0.0);
                held::leave();
                assert!(enter(root, cx), "{height}: the canvas has moved");
                let end = at(2).y + at(2).h + m::gap() - height;
                assert!(
                    root.zen.scrolled() <= end + 0.5,
                    "{height}: not past its end"
                );
                held::leave();
                assert!(!enter(root, cx), "{height}: this one sends");
            }
        }
    });
}

/// The switch is the last thing done: letters wait for the line it shows.
#[gpui::test]
fn letters_after_the_switch_wait_for_the_line_it_shows(cx: &mut TestAppContext) {
    canvas(Some("a"), cx, |root, rx, _, cx| {
        for console in [true, false] {
            let press = held::expect();
            held::type_in("", "x");
            let _ = root
                .tx
                .try_send(ShellEvent::Zen(ZenEvent::Console(console)));
            let _ = root.tx.try_send(ShellEvent::Chosen(press));
            drain(root, rx, cx);
            held::type_in(&chat_view_of("a"), "y");
            assert_eq!(held::waiting(), "xy");
            held::leave();
            assert_eq!(root.zen.console, console);
        }
        assert_eq!(held::drafts(), ["a: xy\nxy"]);
        // Pressed again it asks for no line: the person may write elsewhere.
        let _ = root.tx.try_send(ShellEvent::Zen(ZenEvent::Console(false)));
        drain(root, rx, cx);
        assert!(!held::waits());
    });
}
