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

const SIZE: f32 = 14.2;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Insets {
    left: f32,
    right: f32,
    pub(super) gap: f32,
}

const NORMAL: Insets = Insets {
    left: m::SPACE_3 + m::SPACE_1 / 2.0,
    right: m::SPACE_2,
    gap: super::chip_action::GAP,
};

/// Use up spare padding before reducing the gap by the coloured tile.
/// Hover plugs are deliberately excluded: the name starts in the same place
/// whether or not the pointer is over the tab.
fn insets(width: f32, name: f32, plug: bool) -> Insets {
    let slot = crate::ui::sessions::mark::SLOT;
    let action = if plug {
        super::chip_action::RESERVED
    } else {
        0.0
    };
    let used = NORMAL.left + slot + NORMAL.gap + name.ceil() + action + NORMAL.right;
    let mut missing = (used - width).ceil().max(0.0);
    let mut trim = |space: f32, min: f32| {
        let reduction = (space - min).min(missing);
        missing -= reduction;
        space - reduction
    };
    Insets {
        right: trim(NORMAL.right, m::SPACE_1),
        left: trim(NORMAL.left, m::SPACE_2),
        // The gap is repeated beside a persistent plug.
        gap: (NORMAL.gap - (missing / if plug { 2.0 } else { 1.0 }).ceil()).max(m::SPACE_3 / 2.0),
    }
}

pub(super) fn for_name(
    title: &str,
    qualified: bool,
    width: f32,
    active: bool,
    window: &mut gpui::Window,
) -> Insets {
    if !qualified && width >= super::chip::CHIP_MIN_W + super::chip_action::RESERVED {
        return NORMAL;
    }
    let name = crate::ui::text_fit::measure_as(title, SIZE, gpui::FontWeight::NORMAL, window);
    insets(width, name, active)
}

pub(super) fn chip_style(
    s: &Session,
    is_active: bool,
    first: bool,
    chip_w: f32,
    space: Insets,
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
        .text_size(px(SIZE))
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
            let Insets { left, right, gap } = insets(width, 65.0, true);
            let marks = crate::ui::sessions::mark::SLOT + super::super::chip_action::SIDE;
            let title = width - marks - left - right - 2.0 * gap;
            assert!(title >= 65.0, "title space at {width}: {title}");
        }
    }

    #[test]
    fn only_a_title_that_would_be_cut_can_borrow_space() {
        for width in 115..=220 {
            let width = width as f32;
            for plug in [true, false] {
                let action = if plug {
                    super::super::chip_action::RESERVED
                } else {
                    0.0
                };
                let spare = width
                    - crate::ui::sessions::mark::SLOT
                    - NORMAL.left
                    - NORMAL.right
                    - NORMAL.gap
                    - action;
                assert_eq!(insets(width, spare, plug), NORMAL);
                assert_ne!(insets(width, spare + 0.1, plug), NORMAL);
            }
            assert_eq!(insets(width, 54.0, false), NORMAL);
        }
    }
}
