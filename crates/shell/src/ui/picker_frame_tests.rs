//! Проверки клавиатуры и реальной раскладки пяти поисковых слоёв.
use crate::host_link::ShellEvent;
use gpui::{Context, Entity, Focusable, Keystroke, Render, TestAppContext, prelude::*};
use gpui_component::input::InputState;
use smol::channel::Sender;

#[derive(Clone, Copy)]
enum Picker {
    Palette,
    Files,
    Symbols,
    Pick,
    Find,
}

struct Fixture {
    picker: Picker,
    input: Entity<InputState>,
    tx: Sender<ShellEvent>,
}

impl Render for Fixture {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        let vw = f32::from(window.viewport_size().width);
        let vh = f32::from(window.viewport_size().height);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let content = match self.picker {
            Picker::Palette => crate::ui::command_palette::command_palette(
                &[],
                0,
                &Default::default(),
                "query",
                &self.input,
                vw,
                vh,
                &self.tx,
                p,
            ),
            Picker::Files => crate::ui::quick_open::quick_open(
                &[],
                0,
                0,
                false,
                Some("No matches"),
                &Default::default(),
                &self.input,
                vw,
                vh,
                &self.tx,
                p,
            ),
            Picker::Symbols => crate::ui::workspace_symbols::workspace_symbols(
                &[],
                0,
                false,
                5,
                &Default::default(),
                &self.input,
                vw,
                vh,
                &self.tx,
                p,
            ),
            Picker::Find => crate::ui::find_in_files::find_in_files(
                &[],
                0,
                5,
                false,
                0,
                "0 hits",
                &Default::default(),
                &self.input,
                vw,
                vh,
                &self.tx,
                p,
            ),
            Picker::Pick => {
                let state = crate::ui::quick_pick::QuickPickState::from_request(
                    73,
                    &serde_json::json!([]),
                    &serde_json::json!({"ignoreFocusOut": true}),
                );
                crate::ui::quick_pick::quick_pick(
                    cx.entity(),
                    &state,
                    Some(&self.input),
                    true,
                    "query",
                    &Default::default(),
                    vw,
                    vh,
                    window.scale_factor(),
                    &self.tx,
                    p,
                )
            }
        };
        gpui::div().size_full().child(content)
    }
}

fn assert_escape(picker: Picker, cx: &mut TestAppContext) {
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, visual) = cx.add_window_view(|window, cx| {
        let input = cx.new(|cx| {
            let mut state = InputState::new(window, cx);
            state.set_value("query", window, cx);
            state
        });
        window.focus(&input.read(cx).focus_handle(cx), cx);
        Fixture { picker, input, tx }
    });
    visual.update(|window, cx| window.draw(cx).clear(cx));
    visual.update(|window, cx| {
        window.dispatch_keystroke(Keystroke::parse("escape").unwrap(), cx);
    });
    let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    let closed = events
        .iter()
        .filter(|event| match picker {
            Picker::Palette => matches!(event, ShellEvent::ClosePalette),
            Picker::Files => matches!(event, ShellEvent::CloseQuickOpen),
            Picker::Symbols => matches!(event, ShellEvent::CloseWorkspaceSymbols),
            Picker::Find => matches!(event, ShellEvent::CloseFindInFiles),
            Picker::Pick => matches!(event, ShellEvent::QuickPickResolve(73, None)),
        })
        .count();
    assert_eq!(closed, 1, "focused Input must send exactly one close event");
    assert_eq!(events.len(), 1, "Escape must not accept an item");
}

#[gpui::test]
fn palette_escape_from_focused_input(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    assert_escape(Picker::Palette, cx);
}
#[gpui::test]
fn files_escape_from_focused_input(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    assert_escape(Picker::Files, cx);
}
#[gpui::test]
fn symbols_escape_from_focused_input(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    assert_escape(Picker::Symbols, cx);
}
#[gpui::test]
fn pick_escape_from_focused_input(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    assert_escape(Picker::Pick, cx);
}
#[gpui::test]
fn find_escape_from_focused_input(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    assert_escape(Picker::Find, cx);
}

#[gpui::test]
fn every_picker_fits_short_and_narrow_windows(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    for picker in [
        Picker::Palette,
        Picker::Files,
        Picker::Symbols,
        Picker::Pick,
        Picker::Find,
    ] {
        let (tx, _) = smol::channel::unbounded();
        let (_, mut visual) = cx.add_window_view(|window, cx| Fixture {
            picker,
            input: cx.new(|cx| InputState::new(window, cx)),
            tx,
        });
        for [w, h] in [[640., 120.], [120., 640.], [120., 120.]] {
            visual.simulate_resize(gpui::size(gpui::px(w), gpui::px(h)));
            visual.update(|window, cx| window.draw(cx).clear(cx));
            super::super::popup_tests::assert_bounds(&mut visual, "shell-popup", [w, h]);
        }
    }
}
