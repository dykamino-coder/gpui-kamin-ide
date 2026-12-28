//! Кнопки семплов: виды, отрисовка, ряд кнопок.

use crate::colors::{rgba, tint};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

const RADIUS: f32 = 9.0;

/// How a button with words stands on a panel. On glass: `popover::button`.
#[derive(Clone, Copy, PartialEq)]
pub enum DsBtn {
    Primary,
    Secondary,
    Danger,
    Ghost,
}

pub fn ds_btn(
    kind: DsBtn,
    id: &'static str,
    label: &'static str,
    p: &Palette,
) -> impl IntoElement + StatefulInteractiveElement + ParentElement + Styled {
    let clear = rgba(kamin_theme::Color::hex_a(0x000000, 0.0));
    let [fill, over, ink] = match kind {
        DsBtn::Primary => [rgba(p.pill), tint(rgba(p.pill), 0.86), rgba(p.pill_ink)],
        DsBtn::Secondary => [rgba(p.raise), rgba(p.bg_surface), rgba(p.text_primary)],
        DsBtn::Danger => {
            let red = rgba(p.accent_red);
            [tint(red, 0.16), tint(red, 0.26), red]
        }
        DsBtn::Ghost => [clear, rgba(p.raise), rgba(p.text_secondary)],
    };
    let b = div()
        .id(id)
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
        .cursor_pointer()
        .hover(move |s| s.bg(over))
        // An empty word would still take a gap of the row.
        .when(!label.is_empty(), |b| b.child(label));
    crate::ui::focus_ring::focusable(b, id, RADIUS, rgba(p.accent_primary))
}

/// One of each.
pub fn sample_buttons(p: &Palette) -> AnyElement {
    div()
        .flex()
        .flex_wrap()
        .gap(px(m::SPACE_2))
        .child(ds_btn(DsBtn::Primary, "ds-btn-primary", "Primary", p))
        .child(ds_btn(DsBtn::Secondary, "ds-btn-secondary", "Secondary", p))
        .child(ds_btn(DsBtn::Danger, "ds-btn-danger", "Danger", p))
        .child(ds_btn(DsBtn::Ghost, "ds-btn-ghost", "Ghost", p))
        .into_any_element()
}
