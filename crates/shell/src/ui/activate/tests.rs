//! Настоящие события GPUI: локальная активация перед Root и состояния кнопок.
use super::*;
use crate::actions::PressEnter;
use crate::ui::{dialog_controls::*, focus_ring::*};
use gpui::{
    Context, InteractiveElement, IntoElement, KeyDownEvent, Keystroke, ParentElement, Render,
    Styled, TestAppContext, VisualTestContext, div,
};
use std::{cell::Cell, rc::Rc};

struct Buttons {
    disabled: bool,
    calls: Rc<Cell<usize>>,
    fallback: Rc<Cell<usize>>,
}

impl Render for Buttons {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let calls = self.calls.clone();
        let fallback = self.fallback.clone();
        div()
            .size_full()
            .key_context("Root")
            .on_action(move |_: &PressEnter, _, _| fallback.set(fallback.get() + 1))
            .child(
                div()
                    .debug_selector(|| "button".to_string())
                    .child(dialog_button_bg(
                        "tested-button",
                        "Action",
                        gpui::red().into(),
                        gpui::blue().into(),
                        gpui::white().into(),
                        self.disabled,
                        crate::colors::rgba(p.accent_primary),
                        move |_, _| calls.set(calls.get() + 1),
                    )),
            )
            .child(dialog_button("next-button", "Next", false, p, |_, _| {}))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn fixture(
    cx: &mut TestAppContext,
    disabled: bool,
) -> (Rc<Cell<usize>>, Rc<Cell<usize>>, &mut VisualTestContext) {
    reset_for_tests();
    cx.update(crate::startup::configure);
    let calls = Rc::new(Cell::new(0));
    let fallback = Rc::new(Cell::new(0));
    let (_, visual) = cx.add_window_view(|_, _| Buttons {
        disabled,
        calls: calls.clone(),
        fallback: fallback.clone(),
    });
    for _ in 0..3 {
        draw(visual);
    }
    (calls, fallback, visual)
}

fn key(cx: &mut VisualTestContext, key: &str) {
    cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
    draw(cx);
}

#[gpui::test]
fn focused_button_activates_once_before_the_root_enter_action(cx: &mut TestAppContext) {
    let _guard = TEST_SERIAL.lock().unwrap_or_else(|err| err.into_inner());
    let (calls, fallback, cx) = fixture(cx, false);
    cx.update(|window, cx| {
        focus_id("tested-button", window, cx);
    });
    for (index, key_name) in ["enter", "space"].into_iter().enumerate() {
        key(cx, key_name);
        assert_eq!(calls.get(), index + 1, "{key_name}");
        assert_eq!(fallback.get(), 0, "focused control must consume Enter");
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
    let _guard = TEST_SERIAL.lock().unwrap_or_else(|err| err.into_inner());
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
fn enabled_and_disabled_hover_render_different_backgrounds(cx: &mut TestAppContext) {
    let _guard = TEST_SERIAL.lock().unwrap_or_else(|err| err.into_inner());
    for disabled in [false, true] {
        let (_, _, cx) = fixture(cx, disabled);
        let bounds = cx.debug_bounds("button").unwrap();
        cx.simulate_event(gpui::MouseMoveEvent {
            position: bounds.center(),
            ..Default::default()
        });
        draw(cx);
        cx.update(|window, _| {
            let blue = gpui::blue();
            let hovered = window
                .painted_quads()
                .iter()
                .any(|quad| quad.background.as_solid() == Some(blue));
            assert_eq!(hovered, !disabled, "disabled={disabled}");
        });
    }
}
