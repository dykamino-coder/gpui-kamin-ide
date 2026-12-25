//! Клавиатурный маршрут startup → RootView → rename и tab-стопы.

use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::activate::Activate as _;
use crate::ui::focus_ring::*;
use gpui::{
    Context, Entity, IntoElement, Keystroke, Render, TestAppContext, VisualTestContext, Window,
    div, prelude::*, px,
};
use gpui_component::input::InputState;
use smol::channel::Receiver;

const FIRST: &str = "srow:keymap-first";
const SECOND: &str = "srow:keymap-second";

struct Keys {
    root: Entity<RootView>,
    webview: bool,
    presses: std::rc::Rc<std::cell::Cell<usize>>,
}

impl Render for Keys {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let presses = self.presses.clone();
        self.root.update(cx, |root, cx| {
            let p = kamin_theme::ThemeKind::Dark.palette();
            let mut content = div()
                .size_full()
                .track_focus(&root.focus_handle)
                .key_context(root.keys_go_to())
                .when(self.webview, |d| d.key_context(webview_keys(root)));
            if let Some(input) = &root.rename_input {
                content = content.child(crate::ui::sessions::rename_row::rename_row(
                    input,
                    div().id("rename-row"),
                    false,
                    false,
                    false,
                    gpui::Empty.into_any_element(),
                    &root.tx,
                    p,
                ));
            } else {
                for id in [FIRST, SECOND] {
                    let presses = presses.clone();
                    content = content.child(
                        div()
                            .id(id)
                            .w(px(100.))
                            .h(px(24.))
                            .focus_ring(id, 2., gpui::red().into())
                            .on_press(move |_, _| presses.set(presses.get() + 1))
                            .child(id),
                    );
                }
            }
            root.bind_actions(content, cx)
        })
    }
}

/// Страница с фокусом внутри окна.
fn webview_keys(root: &RootView) -> gpui::KeyContext {
    let mut keys = gpui::KeyContext::parse(root.keys_go_to()).unwrap();
    keys.add("webview");
    keys
}

fn fixture(
    cx: &mut TestAppContext,
) -> (
    Entity<Keys>,
    Entity<RootView>,
    Receiver<ShellEvent>,
    &mut VisualTestContext,
) {
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (keys, visual) = cx.add_window_view(|window, cx| {
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        crate::state::frame::focus::own_keys(&root.read(cx).focus_handle.clone(), window, cx);
        Keys {
            root,
            webview: false,
            presses: Default::default(),
        }
    });
    let root = keys.read_with(visual, |keys, _| keys.root.clone());
    // Хэндлы готовы в первом layout; доводим кадровый снимок и paint до покоя.
    for _ in 0..3 {
        draw(visual);
    }
    (keys, root, rx, visual)
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn press(key: &str, cx: &mut VisualTestContext) -> bool {
    let handled =
        cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
    draw(cx);
    handled
}

fn rename(root: &Entity<RootView>, cx: &mut VisualTestContext) {
    root.update_in(cx, |root, window, cx| {
        let input = cx.new(|cx| {
            let mut input = InputState::new(window, cx);
            input.set_value("Renamed session", window, cx);
            input
        });
        use gpui::Focusable as _;
        window.focus(&input.read(cx).focus_handle(cx), cx);
        root.renaming_session = Some("session-under-edit".into());
        root.rename_input = Some(input);
        cx.notify();
    });
    draw(cx);
}

fn commits(rx: &Receiver<ShellEvent>) -> usize {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter(|event| matches!(event, ShellEvent::CommitRename))
        .count()
}

#[gpui::test]
fn escape_closes_a_menu_while_a_page_has_the_keyboard(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (keys, root, _rx, cx) = fixture(cx);
    keys.update(cx, |keys, _| keys.webview = true);
    root.update(cx, |root, _| root.new_session_menu = Some((10., 10.)));
    draw(cx);
    assert!(press("escape", cx), "the menu takes Escape from the page");
    root.read_with(cx, |root, _| assert_eq!(root.new_session_menu, None));
    assert!(!press("escape", cx), "without a menu Escape is the page's");
}

#[gpui::test]
fn window_keys_work_while_the_focused_element_is_off_screen(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (_, root, _rx, cx) = fixture(cx);
    // Скрытая панель: её элемент держит фокус, но в кадре его нет.
    let hidden = cx.update(|window, cx| {
        let hidden = cx.focus_handle();
        window.focus(&hidden, cx);
        hidden
    });
    root.update(cx, |root, _| root.new_session_menu = Some((10., 10.)));
    draw(cx);
    assert!(press("escape", cx), "Escape reaches the root");
    root.read_with(cx, |root, _| assert_eq!(root.new_session_menu, None));
    cx.update(|window, _| assert!(hidden.is_focused(window), "the focus waits"));
    assert!(press("tab", cx), "Tab reaches the root");
    assert_eq!(focused_id().as_deref(), Some(FIRST));
}

#[gpui::test]
fn enter_commits_the_focused_rename_input_once_and_escape_still_cancels(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (_, root, rx, cx) = fixture(cx);
    rename(&root, cx);
    assert!(press("enter", cx));
    assert_eq!(commits(&rx), 1, "Enter must enqueue one CommitRename");
    root.read_with(cx, |root, cx| {
        assert_eq!(
            root.rename_input.as_ref().unwrap().read(cx).value(),
            "Renamed session"
        );
    });
    assert!(press("escape", cx));
    root.read_with(cx, |root, _| {
        assert!(root.renaming_session.is_none());
        assert!(root.rename_input.is_none());
    });
    assert_eq!(commits(&rx), 0, "Escape must not commit");
}

#[gpui::test]
fn enter_reaches_the_focused_control_unless_something_above_waits_for_it(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (keys, root, _rx, cx) = fixture(cx);
    let presses = keys.read_with(cx, |keys, _| keys.presses.clone());
    press("tab", cx);
    press("enter", cx);
    assert_eq!(presses.get(), 1);
    root.update(cx, |root, _| root.palette_open = true);
    press("enter", cx);
    assert_eq!(presses.get(), 1, "Enter belongs to the open palette");
}

#[gpui::test]
fn keyboard_rename_exit_returns_focus_to_its_row(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (_, root, rx, cx) = fixture(cx);
    for key in ["enter", "escape"] {
        rename(&root, cx);
        root.update(cx, |root, _| {
            root.renaming_session = Some("keymap-first".into());
        });
        assert!(press(key, cx));
        let back = root.update(cx, |root, _| root.modal_focus_return.take());
        assert_eq!(back.as_deref(), Some(FIRST), "{key} must return focus");
        // Строки снова рисуются вместо инпута, как после Commit/CancelRename.
        root.update(cx, |root, cx| {
            root.renaming_session = None;
            root.rename_input = None;
            cx.notify();
        });
        draw(cx);
        cx.update(|window, cx| assert!(focus_id(FIRST, window, cx)));
        draw(cx);
        assert!(press("tab", cx), "Root keys work after {key}");
        assert_eq!(focused_id().as_deref(), Some(SECOND));
    }
    assert_eq!(commits(&rx), 1, "only Enter commits");
}

#[gpui::test]
fn tab_and_shift_tab_move_the_visible_focus_ring_and_respect_webview(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    let (keys, _, _, cx) = fixture(cx);
    cx.update(|window, cx| assert!(focus_id(FIRST, window, cx)));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some(FIRST));
    assert!(press("tab", cx), "Tab must reach focus traversal");
    assert!(debug_state().0);
    assert_eq!(focused_id().as_deref(), Some(SECOND));
    assert!(press("shift-tab", cx));
    assert_eq!(focused_id().as_deref(), Some(FIRST));
    // Проверяем wrap и каждое нажатие, а не только итог чётных 80 шагов.
    for index in 0..80 {
        assert!(press("tab", cx));
        let expected = if index % 2 == 0 { SECOND } else { FIRST };
        assert_eq!(focused_id().as_deref(), Some(expected));
    }
    keys.update(cx, |keys, cx| {
        keys.webview = true;
        cx.notify();
    });
    draw(cx);
    assert!(!press("tab", cx), "Chromium retains its own Tab path");
    assert!(!press("shift-tab", cx));
    assert_eq!(focused_id().as_deref(), Some(FIRST));
}
