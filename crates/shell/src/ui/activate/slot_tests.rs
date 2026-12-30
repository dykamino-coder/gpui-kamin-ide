//! Плитки правой полосы, вкладки слотов и «…» с клавиатуры.
use crate::activity::{PanelSlot, PanelState};
use crate::host_link::ShellEvent;
use crate::ui::focus_ring::*;
use gpui::{Context, Keystroke, Render, TestAppContext, VisualTestContext, prelude::*};
use smol::channel::Sender;

struct Slots {
    tx: Sender<ShellEvent>,
}

impl Render for Slots {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let state = PanelState {
            pinned: vec!["tree".into(), "terminal".into()],
            active: Some("tree".into()),
        };
        let slot = PanelSlot::RightTop;
        gpui::div()
            .size_full()
            .flex()
            .key_context("Root")
            .on_action(|_: &crate::actions::PressEnter, _, cx| cx.propagate())
            .child(crate::ui::rail::rail(
                slot, &state, None, None, p, true, &self.tx,
            ))
            .child(crate::ui::slot_tabs::tab(
                PanelSlot::MainBottom,
                "terminal",
                0,
                Default::default(),
                &self.tx,
                p,
            ))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn a_tool_opens_from_the_keyboard_in_the_rail_and_in_the_tabs(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Slots { tx });
    for _ in 0..3 {
        draw(cx);
    }
    // Порядок Tab: плитки сверху вниз, «…», вкладка.
    let mut order = Vec::new();
    for _ in 0..4 {
        cx.update(|window, cx| window.focus_next(cx));
        draw(cx);
        let id = focused_id().expect("a Tab stop");
        for key in ["enter", "space"] {
            cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
            draw(cx);
            let event = rx.try_recv().expect("the key activates");
            assert!(rx.try_recv().is_err(), "{id}: {key} activated twice");
            let what = match event {
                ShellEvent::ShowTool(slot, tool) => format!("{} {tool}", slot.as_str()),
                ShellEvent::OpenToolPicker(slot, x, y, _) => {
                    assert!(x > 0. && y > 0., "the picker opens at its button");
                    format!("{} picker", slot.as_str())
                }
                _ => panic!("{id}: unexpected event"),
            };
            order.push(what);
        }
    }
    order.dedup();
    let (rail, tabs) = (PanelSlot::RightTop.as_str(), PanelSlot::MainBottom.as_str());
    assert_eq!(
        order,
        [
            format!("{rail} tree"),
            format!("{rail} terminal"),
            format!("{rail} picker"),
            format!("{tabs} terminal"),
        ]
    );
}

struct Restart(Sender<ShellEvent>);

impl Render for Restart {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        crate::ui::term_exit::term_exit(42, 0, p, &self.0).into_any_element()
    }
}

#[gpui::test]
fn restart_after_exit_accepts_both_keyboard_gestures_once(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Restart(tx));
    for _ in 0..3 {
        draw(cx);
    }
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("term-restart"));
    for key in ["enter", "space"] {
        cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
        draw(cx);
        assert!(matches!(
            rx.try_recv(),
            Ok(ShellEvent::Term(crate::events::TermEvent::TermRestart(42)))
        ));
        assert!(rx.try_recv().is_err(), "{key} restarted the shell twice");
    }
}

struct TerminalActions(Sender<ShellEvent>);

impl Render for TerminalActions {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        use crate::ui::pane::{self, Face};
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        gpui::div()
            .key_context("Root")
            .on_action(|_: &crate::actions::PressEnter, _, cx| cx.propagate())
            .child(pane::button(
                "disabled-step",
                "chevron-up",
                "Previous match",
                pane::INLINE,
                Face::Off,
                p,
                |_| panic!("disabled"),
            ))
            .child(crate::ui::term_toolbar::term_toolbar(
                true,
                &[],
                0,
                false,
                None,
                &gpui::ScrollHandle::new(),
                false,
                400.0,
                p,
                &self.0,
            ))
    }
}

#[gpui::test]
fn terminal_dropdown_skips_disabled_actions_and_opens_once(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| TerminalActions(tx));
    for _ in 0..3 {
        draw(cx);
    }
    assert_eq!(debug_state().2, ["term-add-btn"]);
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("term-add-btn"));
    for key in ["enter", "space"] {
        cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
        draw(cx);
        assert!(matches!(
            rx.try_recv(),
            Ok(ShellEvent::Term(crate::events::TermEvent::ToggleTermMenu))
        ));
        assert!(rx.try_recv().is_err());
    }
}
