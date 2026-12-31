//! Inline labels, shortcuts, code and counts for the catalogue.

use crate::colors::{rgba, tint};
use crate::ui::design_panel::MONO;
use gpui::{AnyElement, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::{Color, Palette};

pub(super) fn inline_bits(p: &Palette) -> AnyElement {
    // .chip / .chipMuted / .chipDanger: pad 1×8, r-xs, тон 14% + рамка 30%
    let chip = |label: &'static str, c: Color| {
        div()
            .flex()
            .items_center()
            .gap(px(4.0))
            .px(px(m::SPACE_2))
            .py(px(1.0))
            .rounded(px(m::RADIUS_XS))
            .text_size(px(m::FS_XS))
            .bg(tint(rgba(c), 0.14))
            .text_color(rgba(c))
            .border_1()
            .border_color(tint(rgba(c), 0.3))
            .child(label)
    };
    let inline_bits = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(chip("active", p.accent_green))
        // `.chipMuted` — 12% фон / 25% бордер (у остальных 14/30)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.0))
                .px(px(m::SPACE_2))
                .py(px(1.0))
                .rounded(px(m::RADIUS_XS))
                .text_size(px(m::FS_XS))
                .bg(tint(rgba(p.text_muted), 0.12))
                .text_color(rgba(p.text_muted))
                .border_1()
                .border_color(tint(rgba(p.text_muted), 0.25))
                .child("idle"),
        )
        .child(chip("error", p.accent_red))
        .child(
            // .kbd
            div()
                .font_family(MONO)
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_secondary))
                .bg(rgba(p.raise))
                .px(px(6.0))
                .py(px(2.0))
                .rounded(px(6.0))
                .child("Ctrl+Shift+P"),
        )
        .child(
            // .codeInline
            div()
                .font_family(MONO)
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.accent_primary))
                .bg(tint(rgba(p.accent_primary), 0.10))
                .px(px(6.0))
                .py(px(1.0))
                .rounded(px(m::RADIUS_XS))
                .child("npm run check"),
        )
        .child(
            // .badge: min-w 18 h 18 r9 accent-red / bg-primary 600
            div()
                .min_w(px(18.0))
                .h(px(18.0))
                .px(px(6.0))
                .rounded(px(9.0))
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(m::FS_XS))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .bg(rgba(p.accent_red))
                .text_color(rgba(p.bg_primary))
                .child("3"),
        );
    inline_bits.into_any_element()
}
