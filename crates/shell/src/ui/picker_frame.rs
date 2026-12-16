//! Общая рамка поисковых оверлеев; содержимое и политика закрытия у потребителя.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use gpui::{Div, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

#[derive(Clone, Copy)]
pub(crate) enum Style {
    Modal,
    Soft,
}

pub(crate) fn backdrop(style: Style) -> Div {
    div()
        .absolute()
        .top_0()
        .left_0()
        .size_full()
        .bg(match style {
            Style::Modal => crate::ui::scrim::modal(),
            Style::Soft => crate::ui::scrim::soft_literal(),
        })
}

pub(crate) fn panel(style: Style, p: &Palette) -> Div {
    let (border, shadow) = match style {
        Style::Modal => (0.8, crate::ui::shadows::modal()),
        Style::Soft => (0.6, crate::ui::shadows::dropdown()),
    };
    div()
        .flex()
        .flex_col()
        .overflow_hidden()
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_mantle))
        .border_1()
        .border_color(tint(rgba(p.bg_surface), border))
        .shadow(shadow)
}

pub(crate) fn keys(
    frame: Div,
    tx: &smol::channel::Sender<ShellEvent>,
    close: ShellEvent,
    accept: Vec<ShellEvent>,
) -> Div {
    let tx_close = tx.clone();
    let tx = tx.clone();
    frame
        .capture_key_down(move |ev: &gpui::KeyDownEvent, _, cx| {
            if ev.keystroke.key.as_str() == "escape" {
                cx.stop_propagation();
                let _ = tx_close.try_send(close.clone());
            }
        })
        .on_key_down(move |ev: &gpui::KeyDownEvent, _, _| {
            if ev.keystroke.key.as_str() == "enter" {
                for event in &accept {
                    let _ = tx.try_send(event.clone());
                }
            }
        })
}

#[cfg(test)]
mod tests {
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
        fn render(&mut self, _: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
            let p = kamin_theme::ThemeKind::Dark.palette();
            let content = match self.picker {
                Picker::Palette => crate::ui::command_palette::command_palette(
                    &[],
                    "query",
                    &self.input,
                    1024.,
                    768.,
                    &self.tx,
                    p,
                ),
                Picker::Files => crate::ui::quick_open::quick_open(
                    &[],
                    0,
                    false,
                    "query",
                    &self.input,
                    1024.,
                    768.,
                    &self.tx,
                    p,
                ),
                Picker::Symbols => crate::ui::workspace_symbols::workspace_symbols(
                    &[],
                    0,
                    false,
                    5,
                    &self.input,
                    1024.,
                    768.,
                    &self.tx,
                    p,
                ),
                Picker::Find => crate::ui::find_in_files::find_in_files(
                    &[],
                    0,
                    5,
                    false,
                    &self.input,
                    1024.,
                    768.,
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
                        &state,
                        Some(&self.input),
                        true,
                        "query",
                        1024.,
                        768.,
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
        assert_escape(Picker::Palette, cx);
    }
    #[gpui::test]
    fn files_escape_from_focused_input(cx: &mut TestAppContext) {
        assert_escape(Picker::Files, cx);
    }
    #[gpui::test]
    fn symbols_escape_from_focused_input(cx: &mut TestAppContext) {
        assert_escape(Picker::Symbols, cx);
    }
    #[gpui::test]
    fn pick_escape_from_focused_input(cx: &mut TestAppContext) {
        assert_escape(Picker::Pick, cx);
    }
    #[gpui::test]
    fn find_escape_from_focused_input(cx: &mut TestAppContext) {
        assert_escape(Picker::Find, cx);
    }
}
