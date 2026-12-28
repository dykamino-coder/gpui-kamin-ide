//! The buttons with words of dialogs and notes.

use crate::colors::{rgba, tint};
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use gpui::prelude::*;
use gpui::{AnyElement, App, SharedString, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

const RADIUS: f32 = 9.0;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Quiet,
    /// What the person most likely came for.
    Main,
    /// It takes something away.
    Red,
}

/// `off`: it cannot be pressed now.
pub(crate) fn button(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    kind: Kind,
    off: bool,
    p: &Palette,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    let id: SharedString = id.into();
    let g = &p.glass;
    let [fill, over, ink] = match kind {
        Kind::Quiet => [rgba(g.track), rgba(g.fill_2), rgba(g.ink)],
        Kind::Main => [rgba(p.pill), tint(rgba(p.pill), 0.86), rgba(p.pill_ink)],
        Kind::Red => {
            let red = rgba(p.accent_red);
            [tint(red, 0.16), tint(red, 0.26), red]
        }
    };
    let button = div()
        .id(id.clone())
        .flex_shrink_0()
        .h(px(30.0))
        .px(px(13.0))
        .flex()
        .items_center()
        .rounded(px(RADIUS))
        .bg(fill)
        .text_size(px(m::FS_LINE))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(ink)
        .child(label.into());
    if off {
        return button
            .opacity(0.5)
            .cursor(gpui::CursorStyle::OperationNotAllowed)
            .into_any_element();
    }
    let button = button
        .cursor_pointer()
        .hover(move |s| s.bg(over))
        .on_press(act);
    focusable(button, &id, RADIUS, rgba(p.accent_primary)).into_any_element()
}
