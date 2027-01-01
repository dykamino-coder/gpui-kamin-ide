//! A tab of the chat, of its console and of the terminal, pressed and typed after.

use super::*;
use crate::host::webview_documents::{CHAT_VIEW_ID, CONSOLE_VIEW_ID};
use crate::host_link::ShellEvent;
use crate::ui::activity::gestures::tool_gestures;
use crate::ui::focus_ring::{self, FocusRing as _, test_scope};
use gpui::prelude::*;
use gpui::{Context, Entity, Keystroke, MouseButton, TestAppContext, VisualTestContext, div, px};
use smol::channel::Receiver;

const TABS: [(PanelSlot, &str); 3] = [
    (PanelSlot::Main, "claudeBridge"),
    (PanelSlot::CentralBottom, "claudeBridgeConsole"),
    (PanelSlot::MainBottom, "terminal"),
];

struct Shell(Entity<RootView>);

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        self.0.update(cx, |root, cx| {
            let tabs = TABS.map(|(slot, tool)| {
                let tab = div().id(tool).debug_selector(|| tool.into()).size(px(40.));
                tool_gestures(tab, slot, tool, 0, &root.tx, |_| false).focus_ring(
                    &format!("st:{}:{tool}", slot.as_str()),
                    0.,
                    gpui::rgba(0),
                )
            });
            let keys = cx.listener(|root, event: &gpui::KeyDownEvent, window, cx| {
                if root.before_typing(event, window, cx) {
                    cx.stop_propagation();
                }
            });
            let left = cx.listener(|root, event: &gpui::KeyDownEvent, window, _| {
                if root.focus_handle.is_focused(window) {
                    held::root_key(&event.keystroke);
                }
            });
            let pane = div()
                .size_full()
                .track_focus(&root.focus_handle)
                .capture_key_down(keys)
                .on_key_down(left);
            let terminal = div().track_focus(&root.terminal_focus).size(px(40.));
            root.bind_mouse(pane, cx).children(tabs).child(terminal)
        })
    }
}

fn open(
    cx: &mut TestAppContext,
) -> (
    Entity<RootView>,
    Receiver<ShellEvent>,
    &mut VisualTestContext,
) {
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.new(|cx| {
        let mut root = RootView::initial_state(tx, cx);
        let row = serde_json::json!({"id": "a", "name": "a", "projectId": "p", "open": true,
            "lastOpened": 1, "createdAt": 1});
        let snap = serde_json::json!({"activeSessionId": "a", "projects": [], "sessions": [row]});
        held::expect_first();
        root.apply(ShellEvent::Sessions(snap), cx);
        held::leave();
        root.zen.on = false;
        root.pending_keyboard_view = None;
        (root.activity).move_activity(PanelSlot::MainBottom, "terminal", PanelSlot::MainBottom, 0);
        root.activity.set_active(PanelSlot::MainBottom, "terminal");
        root
    });
    let shell = root.clone();
    let (_, cx) = cx.add_window_view(|window, cx| {
        let handle = root.read(cx).focus_handle.clone();
        crate::state::frame::focus::own_keys(&handle, window, cx);
        Shell(root)
    });
    draw(cx);
    while rx.try_recv().is_ok() {}
    (shell, rx, cx)
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn click(cx: &mut VisualTestContext, tool: &'static str) {
    let at = cx.debug_bounds(tool).expect(tool).center();
    cx.simulate_mouse_move(at, None, Default::default());
    cx.simulate_mouse_down(at, MouseButton::Left, Default::default());
    cx.simulate_mouse_up(at, MouseButton::Left, Default::default());
    draw(cx);
}

fn letter(cx: &mut VisualTestContext, text: &'static str) {
    let mut stroke = Keystroke::parse(if text == " " { "space" } else { text }).unwrap();
    stroke.key_char = Some(text.into());
    cx.update(|window, cx| window.dispatch_keystroke(stroke, cx));
    draw(cx);
}

fn handle(cx: &mut VisualTestContext, root: &Entity<RootView>, rx: &Receiver<ShellEvent>) {
    while let Ok(event) = rx.try_recv() {
        root.update(cx, |root, cx| root.apply(event, cx));
    }
}

#[gpui::test]
fn letters_after_a_click_wait_for_the_page_of_the_tool(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (root, rx, cx) = open(cx);
    for (tool, page) in [
        ("claudeBridgeConsole", CONSOLE_VIEW_ID),
        ("claudeBridge", CHAT_VIEW_ID),
    ] {
        click(cx, tool);
        // The window is busy: the click is not handled yet.
        letter(cx, "a");
        handle(cx, &root, &rx);
        letter(cx, "b");
        assert_eq!(held::waiting(), "ab", "{tool}");
        assert_eq!(held::meant_for().as_deref(), Some(page));
        root.update(cx, |root, _| {
            assert_eq!(root.pending_keyboard_view.take().as_deref(), Some(page));
            assert!(root.tool_drag.is_none() && root.tool_click.is_none());
        });
    }
    held::leave();
    assert_eq!(held::drafts(), ["a: ab\nab"], "nothing is thrown away");
}

#[gpui::test]
fn the_terminal_gets_the_keyboard_with_its_tab(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (root, rx, cx) = open(cx);
    click(cx, "terminal");
    handle(cx, &root, &rx);
    root.update(cx, |root, _| assert!(root.term.takes_keys));
    assert!(!held::waits());
}

#[gpui::test]
fn whoever_chooses_with_the_keyboard_stays_on_the_tab_until_a_letter(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (root, rx, cx) = open(cx);
    let tab = format!(
        "st:{}:claudeBridgeConsole",
        PanelSlot::CentralBottom.as_str()
    );
    let tab = tab.as_str();
    cx.update(|window, cx| focus_ring::focus_id(tab, window, cx));
    draw(cx);
    let at =
        |cx: &mut VisualTestContext| cx.update(|window, cx| focus_ring::focused_now(window, cx));
    for key in ["enter", "right", "ctrl-c"] {
        cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
    }
    letter(cx, " ");
    handle(cx, &root, &rx);
    assert_eq!(at(cx).as_deref(), Some(tab));
    root.update(cx, |root, _| assert_eq!(root.pending_keyboard_view, None));
    letter(cx, "x");
    letter(cx, "y");
    assert_eq!(held::waiting(), "xy");
    root.update(cx, |root, _| {
        assert_eq!(root.pending_keyboard_view.as_deref(), Some(CONSOLE_VIEW_ID));
    });
}

#[gpui::test]
fn the_first_letter_on_the_terminals_tab_is_for_the_terminal(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (root, _rx, cx) = open(cx);
    root.update(cx, |root, _| {
        root.activity.pin(PanelSlot::MainBottom, "terminal");
    });
    let tab = format!("st:{}:terminal", PanelSlot::MainBottom.as_str());
    cx.update(|window, cx| focus_ring::focus_id(&tab, window, cx));
    draw(cx);
    let in_terminal = |cx: &mut VisualTestContext| {
        cx.update(|window, cx| root.read(cx).terminal_focus.is_focused(window))
    };
    assert!(!in_terminal(cx), "the keyboard is on the tab");
    let (session, job) = crate::term::spawn::tests::fixture();
    root.update(cx, |root, _| root.term.terminals.push(session));
    letter(cx, "7");
    assert!(in_terminal(cx));
    let writes = crate::term::spawn::tests::writes(&job);
    assert_eq!(writes, 1, "the letter that has brought the keyboard");
    assert!(!held::waits(), "no page waits for it");
}

/// The console has not said yet that it is ready, and the person goes on in the
/// chat: what he types there is not for the console.
#[gpui::test]
fn a_press_in_the_chat_ends_the_wait_for_the_console(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (root, rx, cx) = open(cx);
    click(cx, "claudeBridgeConsole");
    handle(cx, &root, &rx);
    held::type_in(CONSOLE_VIEW_ID, "for the console");
    assert_eq!(held::waiting(), "for the console");
    held::turned_to(CONSOLE_VIEW_ID);
    assert!(held::waits(), "it is the page the letters wait for");
    held::turned_to(CHAT_VIEW_ID);
    assert!(!held::waits());
    assert_eq!(held::drafts(), ["a: for the console"]);
}
