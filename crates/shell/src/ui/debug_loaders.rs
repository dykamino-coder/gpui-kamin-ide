//! Debug preview calls the real loader builders with no session or Bridge token.

use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_theme::Palette;

use super::orb::LONG;

pub(crate) fn preview(p: &'static Palette) -> AnyElement {
    let color = crate::colors::rgba(p.accent_primary);
    div()
        .flex()
        .flex_col()
        .size_full()
        .gap(px(16.0))
        .child(
            div()
                .relative()
                .flex_1()
                .min_h(px(200.0))
                .child(super::webview_skeleton::skeleton("", LONG, p)),
        )
        .child(super::waiting::waiting("acceptance-spinner", 24.0, color))
        .into_any_element()
}
