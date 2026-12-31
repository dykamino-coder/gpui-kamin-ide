//! The strip at the right edge: the tools of both right slots. It is drawn
//! whether or not their panels are shown: visibility is the Layout flags
//! (`layout_visibility`), and the strip is how a hidden panel comes back.

use crate::activity::PanelSlot;
use crate::state::model::RootView;
use crate::ui::card::{Bar, bar};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn right_rail(&self, p: &'static Palette) -> AnyElement {
        let layout = self.layout_on_screen();
        let half = |slot| {
            div().flex_1().min_h(px(0.)).child(crate::ui::rail::rail(
                slot,
                self.activity.state(slot),
                self.tool_drag_over_index(slot),
                self.tool_dragging_in(slot),
                p,
                crate::slot_toggle::slot_shown(&layout, slot),
                &self.tx,
            ))
        };
        div()
            .id("right-rail")
            .debug_selector(|| "right-rail".into())
            .relative()
            .flex_shrink_0()
            // Half of the gap is the margin of the panel beside it
            .ml(px(m::gap() / 2.0))
            .w(px(m::RIGHT_RAIL_WIDTH))
            .h_full()
            .flex()
            .flex_col()
            .child(bar(p, Bar::Right))
            .child(crate::ui::activity::tile::strip(PanelSlot::RightTop).ground())
            .child(half(PanelSlot::RightTop))
            .child(half(PanelSlot::RightBottom))
            .child(crate::ui::activity::tile::strip(PanelSlot::RightTop).layer())
            .into_any_element()
    }
}
