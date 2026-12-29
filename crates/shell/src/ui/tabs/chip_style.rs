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

pub(super) struct Insets {
    left: f32,
    right: f32,
    pub(super) gap: f32,
}

/// Spend spare width on breathing room. Base this on the tab's allotted
/// width, not hover, so neither the chat mark nor the start of the name moves.
pub(super) fn insets(width: f32) -> Insets {
    let min = super::chip::CHIP_MIN_W;
    let t = ((width - min) / super::chip_action::RESERVED).clamp(0.0, 1.0);
    let mix = |small: f32, normal: f32| (small + (normal - small) * t).round();
    Insets {
        left: mix(m::SPACE_2, m::SPACE_3 + m::SPACE_1 / 2.0),
        right: mix(m::SPACE_1, m::SPACE_2),
        gap: mix(m::SPACE_3 / 2.0, super::chip_action::GAP),
    }
}

pub(crate) fn chip_style(
    s: &Session,
    is_active: bool,
    first: bool,
    chip_w: f32,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let space = insets(chip_w);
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
        .gap(px(space.gap))
        .pl(px(space.left))
        .pr(px(space.right))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_title_fits_beside_the_plug_when_tabs_are_tight() {
        for width in 127..=220 {
            let width = width as f32;
            let Insets { left, right, gap } = insets(width);
            let marks = crate::ui::sessions::mark::SLOT + super::super::chip_action::SIDE;
            let title = width - marks - left - right - 2.0 * gap;
            assert!(title >= 65.0, "title space at {width}: {title}");
        }
    }
}
