//! The ground of a session tab.

use crate::colors::rgba;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;

/// The tabs share the highlight and the ground of the chosen one.
pub(crate) const TABS: Strip = Strip::new("chat-tabs", Axis::Across, m::RADIUS_MD);

pub(crate) fn chip_style(
    s: &Session,
    is_active: bool,
    first: bool,
    chip_w: f32,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let bright = rgba(p.text_primary);
    let ground = Ground::of(is_active, rgba(p.bg_surface), rgba(p.raise));
    let tab = div().id(SharedString::from(format!("tab-{}", s.id)));
    TABS.cell(tab, s.id.clone(), ground)
        .occlude() // the strip moves the window
        .when(first, |d| {
            d.child(crate::probe::registry::probe_area("session-chip"))
        })
        .flex()
        .items_center()
        .gap(px(super::chip_action::GAP))
        .pl(px(14.0))
        .pr(px(m::SPACE_2))
        .mr(px(super::chip::CHIP_GAP))
        .h(px(42.0))
        // Counted by `session_tabs`: a tab that does not fit goes to the menu
        .w(px(chip_w))
        .flex_shrink_0()
        .rounded(px(m::RADIUS_MD))
        .overflow_hidden()
        .cursor_pointer()
        .text_size(px(14.2))
        .map(|tab| {
            if is_active {
                tab.text_color(bright)
            } else {
                tab.text_color(rgba(p.text_secondary))
                    .hover(move |st| st.text_color(bright))
            }
        })
}
