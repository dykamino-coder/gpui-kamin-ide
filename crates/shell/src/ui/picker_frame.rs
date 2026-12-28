//! The window of all that a person finds by typing: commands, files, symbols,
//! text in files and the questions of extensions. A field with the results under
//! it, and the program behind it dimmed.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::icon::ui_icon;
use crate::ui::popover::menu::{self, Menu};
use crate::ui::popover::place::{Place, Width};
use crate::ui::popover::sheet::Sheet;
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, SharedString, Stateful, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const WIDTH: f32 = 640.0;
/// The part of the program above the window.
const TOP: f32 = 0.13;
const FS_FIELD: f32 = 16.0;
/// Between the edge of the window and its words.
const PAD: f32 = 16.0;

/// The most that the rows take.
pub(crate) fn list_height(viewport_h: f32) -> f32 {
    (0.56 * viewport_h).min(420.0)
}

pub(crate) struct Picker<'a> {
    pub name: &'static str,
    pub width: f32,
    pub close: ShellEvent,
    /// A click beside the window closes it too.
    pub beside: bool,
    /// What Enter does.
    pub accept: Vec<ShellEvent>,
    pub tx: &'a Sender<ShellEvent>,
    pub p: &'static Palette,
}

impl Picker<'_> {
    /// The window with `parts` one under another.
    pub(crate) fn around(self, parts: impl IntoIterator<Item = AnyElement>) -> AnyElement {
        let place = Place::Top(TOP);
        let sheet = Sheet::new(self.name, place, Width::Of(self.width), self.p)
            .veil(crate::ui::scrim::veil())
            .children(parts);
        let (tx, close) = (self.tx.clone(), self.close.clone());
        // Both ends of the click are beside the window: text can be selected in
        // the field beyond its edge, and the press that opened the window may
        // end here.
        let frame = div()
            .id(SharedString::from(format!("{}-beside", self.name)))
            .absolute()
            .inset_0()
            .when(self.beside, |frame| {
                frame.on_click(move |_, _, _| {
                    let _ = tx.try_send(close.clone());
                })
            });
        keys(frame, self.tx, self.close, self.accept)
            .child(sheet)
            .into_any_element()
    }
}

fn keys(
    frame: Stateful<gpui::Div>,
    tx: &Sender<ShellEvent>,
    close: ShellEvent,
    accept: Vec<ShellEvent>,
) -> Stateful<gpui::Div> {
    let (tx_close, tx) = (tx.clone(), tx.clone());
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

pub(crate) fn field(input: &Entity<InputState>, p: &Palette) -> AnyElement {
    let g = &p.glass;
    div()
        .flex_shrink_0()
        .h(px(54.0))
        .px(px(18.0))
        .flex()
        .items_center()
        .gap(px(12.0))
        .border_b_1()
        .border_color(rgba(g.line))
        .text_color(rgba(g.ink))
        .child(ui_icon("search", 18.0).text_color(rgba(g.ink_3)))
        .child(
            div().flex_1().min_w(px(0.0)).child(
                Input::new(input)
                    .appearance(false)
                    .with_size(gpui_component::Size::Size(px(FS_FIELD / 0.875)))
                    .px_0()
                    .py_0(),
            ),
        )
        .child(menu::keys("Esc", p))
        .into_any_element()
}

/// The rows, or `none` when nothing was found.
pub(crate) fn list(
    menu: Menu,
    rows: Vec<AnyElement>,
    none: Option<SharedString>,
    most: f32,
    reveal: &RowReveal,
) -> AnyElement {
    let none = none.filter(|_| rows.is_empty());
    let list = div()
        .flex()
        .flex_col()
        .p(px(menu::PAD))
        .max_h(px(most))
        .overflow_y_scrollbar_with(&reveal.scroll)
        .children(none.map(|text| menu.nothing(text)))
        .children(rows);
    menu.strip
        .around(list)
        .min_h(px(0.0))
        .flex()
        .flex_col()
        .into_any_element()
}

/// A quiet line of words above or below the rows.
pub(crate) fn words(text: impl Into<SharedString>, p: &Palette) -> gpui::Div {
    div()
        .flex_shrink_0()
        .h(px(34.0))
        .px(px(PAD))
        .flex()
        .items_center()
        .text_size(px(m::FS_XS))
        .text_color(rgba(p.glass.ink_3))
        .child(text.into())
}

/// The same as the lowest line of the window.
pub(crate) fn foot(text: impl Into<SharedString>, p: &Palette) -> AnyElement {
    words(text, p)
        .border_t_1()
        .border_color(rgba(p.glass.line))
        .into_any_element()
}

#[cfg(test)]
#[path = "picker_frame_tests.rs"]
mod tests;
