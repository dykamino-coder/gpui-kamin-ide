//! Настоящие события GPUI: Root пропускает Enter к кнопке, и состояния кнопок.
use super::*;
use crate::actions::PressEnter;
use crate::ui::focus_ring::*;
use crate::ui::popover::button::{Kind, button};
use gpui::{
    Context, InteractiveElement, IntoElement, KeyDownEvent, Keystroke, ParentElement, Render,
    Styled, TestAppContext, VisualTestContext, div,
};
use std::{cell::Cell, rc::Rc};

struct Buttons {
    disabled: bool,
    calls: Rc<Cell<usize>>,
    root: Rc<Cell<usize>>,
}

impl Render for Buttons {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let calls = self.calls.clone();
        let root = self.root.clone();
        div()
            .size_full()
            .flex()
            .flex_col()
            .key_context("Root")
            .on_action(move |_: &PressEnter, _, cx| {
                root.set(root.get() + 1);
                cx.propagate();
            })
            .child(
                div()
                    .self_start()
                    .debug_selector(|| "button".to_string())
                    .child(button(
                        "tested-button",
                        "Action",
                        Kind::Main,
                        self.disabled,
                        p,
                        move |_, _| calls.set(calls.get() + 1),
                    )),
            )
            .child(button(
                "next-button",
                "Next",
                Kind::Quiet,
                false,
                p,
                |_, _| {},
            ))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn fixture(
    cx: &mut TestAppContext,
    disabled: bool,
) -> (Rc<Cell<usize>>, Rc<Cell<usize>>, &mut VisualTestContext) {
    cx.update(crate::startup::configure);
    let calls = Rc::new(Cell::new(0));
    let root = Rc::new(Cell::new(0));
    let (_, visual) = cx.add_window_view(|_, _| Buttons {
        disabled,
        calls: calls.clone(),
        root: root.clone(),
    });
    for _ in 0..3 {
        draw(visual);
    }
    (calls, root, visual)
}

fn key(cx: &mut VisualTestContext, key: &'static str) {
    cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
    draw(cx);
}

#[gpui::test]
fn focused_button_activates_once_with_the_key_root_passed_on(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (calls, root, cx) = fixture(cx, false);
    cx.update(|window, cx| {
        focus_id("tested-button", window, cx);
    });
    for (index, key_name) in ["enter", "space"].into_iter().enumerate() {
        key(cx, key_name);
        assert_eq!(calls.get(), index + 1, "{key_name}");
        assert_eq!(root.get(), 1, "Root sees Enter first, and only Enter");
    }
    for key_name in ["ctrl-space", "shift-space", "alt-space"] {
        key(cx, key_name);
    }
    cx.simulate_event(KeyDownEvent {
        keystroke: Keystroke::parse("space").unwrap(),
        is_held: true,
        prefer_character_input: false,
    });
    assert_eq!(
        calls.get(),
        2,
        "modifiers and Space autorepeat must not activate"
    );
}

#[gpui::test]
fn disabled_button_is_not_a_tab_stop_and_does_not_click(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    let (calls, _, cx) = fixture(cx, true);
    assert_eq!(debug_state().2, ["next-button"]);
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("next-button"));
    let bounds = cx.debug_bounds("button").unwrap();
    cx.simulate_click(bounds.center(), gpui::Modifiers::default());
    assert_eq!(calls.get(), 0);
}

#[gpui::test]
fn enabled_hover_paints_feedback(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    assert_hover_feedback(cx, false);
}

#[gpui::test]
fn disabled_hover_does_not_paint_feedback(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    assert_hover_feedback(cx, true);
}

fn assert_hover_feedback(cx: &mut TestAppContext, disabled: bool) {
    let (_, _, cx) = fixture(cx, disabled);
    let bounds = cx.debug_bounds("button").unwrap();
    let grounds = |cx: &mut VisualTestContext| {
        draw(cx);
        cx.update(|window, _| {
            (window.painted_quads().iter())
                .map(|quad| quad.background.as_solid())
                .collect::<Vec<_>>()
        })
    };
    let point_at = |cx: &mut VisualTestContext, position| {
        cx.simulate_event(gpui::MouseMoveEvent {
            position,
            ..Default::default()
        });
    };
    // The pointer of a new window stands at its corner, where the button is.
    point_at(cx, bounds.bottom_right() * 4.0);
    let before = grounds(cx);
    point_at(cx, bounds.center());
    assert_eq!(grounds(cx) != before, !disabled, "disabled={disabled}");
}

#[gpui::test]
fn live_review_dialog_buttons_share_vertical_metrics(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    struct Pair;
    impl Render for Pair {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            begin_frame(window, cx);
            let p = kamin_theme::ThemeKind::Dark.palette();
            div()
                .flex()
                .items_start()
                .child(div().debug_selector(|| "secondary".into()).child(button(
                    "secondary-control",
                    "Cancel",
                    Kind::Quiet,
                    false,
                    p,
                    |_, _| {},
                )))
                .child(div().debug_selector(|| "primary".into()).child(button(
                    "primary-control",
                    "Discard",
                    Kind::Red,
                    false,
                    p,
                    |_, _| {},
                )))
        }
    }
    cx.update(crate::startup::configure);
    let (_, visual) = cx.add_window_view(|_, _| Pair);
    draw(visual);
    let a = visual.debug_bounds("secondary").unwrap();
    let b = visual.debug_bounds("primary").unwrap();
    assert_eq!(a.size.height, b.size.height);
}
