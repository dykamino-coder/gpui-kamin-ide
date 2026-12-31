//! A narrow window sets the right column aside: squeezed with the others it
//! shows nothing readable. The saved layout is not touched, so a wide window
//! has the column again; the strip of its tools stays and brings it back.

use super::model::RootView;
use crate::activity::PanelSlot;
use kamin_model::LayoutSnapshot;
use std::borrow::Cow;

/// Below this width of the window the right column makes room for the others.
const NARROW: f32 = 1400.0;

#[derive(Default)]
pub(crate) struct RightAside {
    narrow: bool,
    /// The person or an extension asked for the column in this narrow window.
    asked: bool,
}

impl RightAside {
    fn away(&self) -> bool {
        self.narrow && !self.asked
    }
}

fn of_the_right(slot: PanelSlot) -> bool {
    matches!(slot, PanelSlot::RightTop | PanelSlot::RightBottom)
}

impl RootView {
    pub(super) fn right_fits(&mut self, window_width: f32) {
        let aside = &mut self.right_aside;
        aside.narrow = window_width < NARROW;
        aside.asked &= aside.narrow;
    }

    pub(super) fn right_is_narrow(&self) -> bool {
        self.right_aside.narrow
    }

    /// The layout as the window shows it: the saved one, without the right
    /// column while it is set aside.
    pub(crate) fn layout_on_screen(&self) -> Cow<'_, LayoutSnapshot> {
        if !self.right_aside.away() || !self.layout.right_panel_visible {
            return Cow::Borrowed(&self.layout);
        }
        let mut shown = self.layout.clone();
        shown.right_panel_visible = false;
        Cow::Owned(shown)
    }

    /// A tool or a card of the right column is wanted on the screen.
    pub(crate) fn want_slot(&mut self, slot: PanelSlot) {
        if of_the_right(slot) {
            self.right_aside.asked = self.right_aside.narrow;
        }
    }

    /// Show a card that is not on the screen, hide one that is.
    pub(crate) fn toggle_slot_panel(&mut self, slot: PanelSlot) {
        let patch = if of_the_right(slot) && self.right_aside.away() {
            self.want_slot(slot);
            let flags = crate::layout_visibility::slot_flags(slot);
            crate::layout_visibility::set_flags(&mut self.layout, flags, true)
        } else {
            crate::slot_toggle::toggle_slot(&mut self.layout, slot)
        };
        self.persist_layout_patch(patch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slot_toggle::slot_shown;
    use gpui::{AppContext as _, TestAppContext};

    fn root(cx: &mut TestAppContext, check: impl FnOnce(&mut RootView)) {
        cx.update(gpui_component::init);
        let (tx, _rx) = smol::channel::unbounded();
        let view = cx.new(|cx| RootView::initial_state(tx, cx));
        view.update(cx, |root, _| {
            root.layout.right_panel_visible = true;
            root.layout.right_panel_top_visible = true;
            check(root)
        });
    }

    fn shown(root: &RootView) -> bool {
        slot_shown(&root.layout_on_screen(), PanelSlot::RightTop)
    }

    #[gpui::test]
    fn a_narrow_window_sets_the_right_column_aside_and_keeps_the_layout(cx: &mut TestAppContext) {
        root(cx, |r| {
            r.right_fits(NARROW);
            assert!(shown(r));
            r.right_fits(NARROW - 1.0);
            assert!(!shown(r));
            assert!(
                r.layout.right_panel_visible,
                "the saved layout is as it was"
            );
            r.right_fits(NARROW);
            assert!(shown(r));
        });
    }

    #[gpui::test]
    fn a_wanted_tool_brings_the_column_back_until_the_window_was_wide(cx: &mut TestAppContext) {
        root(cx, |r| {
            r.right_fits(1100.0);
            r.want_slot(PanelSlot::Main);
            assert!(!shown(r), "another slot does not ask for it");
            r.want_slot(PanelSlot::RightBottom);
            r.right_fits(1100.0);
            assert!(shown(r));
            r.right_fits(1500.0);
            r.right_fits(1100.0);
            assert!(!shown(r));
        });
    }

    #[gpui::test]
    fn the_eye_shows_a_card_set_aside_then_hides_it(cx: &mut TestAppContext) {
        root(cx, |r| {
            r.right_fits(1100.0);
            r.toggle_slot_panel(PanelSlot::RightTop);
            assert!(shown(r));
            r.toggle_slot_panel(PanelSlot::RightTop);
            assert!(!shown(r) && !r.layout.right_panel_top_visible);
        });
    }

    #[gpui::test]
    fn an_asked_column_is_wide_enough_to_read(cx: &mut TestAppContext) {
        root(cx, |r| {
            r.layout.right_panel_width_px = 120.0;
            r.right_fits(1100.0);
            assert_eq!(r.panel_widths().1, crate::state::metrics::RIGHT_NARROW);
        });
    }
}
