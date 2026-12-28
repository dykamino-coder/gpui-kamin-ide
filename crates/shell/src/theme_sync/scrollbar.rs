//! The shape of the scrollbars: a thin line in the middle of its track.

use gpui::px;
use gpui_component::theme::ScrollbarStyles;

/// The track takes the pointer, the line is seen.
pub(crate) const TRACK: f32 = 11.0;
pub(crate) const LINE: f32 = 4.0;

pub(super) fn styles(styles: ScrollbarStyles) -> ScrollbarStyles {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        return styles;
    }
    let (line, inset) = (px(LINE), px((TRACK - LINE) / 2.0));
    styles
        .track(|style| style.width(px(TRACK)))
        .thumb(|style| style.width(line).inset(inset).radius(line / 2.0))
        .thumb_hover(|style| style.width(line).inset(inset).radius(line / 2.0))
        .thumb_active(|style| style.width(line).inset(inset).radius(line / 2.0))
}
