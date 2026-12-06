//! Rails of the right column. They are drawn whether or not their panel is
//! shown: visibility is the Layout flags (`state::layout_flags`), the rail is
//! how a hidden panel comes back (VS Code activity bar with a closed sidebar).

use crate::activity::PanelSlot;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    /// One slot's rail: its pinned tools, the "…" picker and drop target.
    pub(crate) fn slot_rail(&self, slot: PanelSlot, bottom: bool, p: &Palette) -> AnyElement {
        crate::ui::rail::rail(
            slot,
            self.activity.state(slot),
            self.tool_drag_over_index(slot),
            self.tool_dragging_in(slot),
            p,
            bottom,
            &self.tx,
        )
    }

    /// Both right rails in one column with no card of their own: used when
    /// the whole right panel is hidden, and beside the top card when only
    /// the bottom card is hidden.
    pub(crate) fn right_rail_stack(&self, p: &Palette) -> AnyElement {
        div()
            .id("right-rail-stack")
            .flex_shrink_0()
            .w(px(m::ACTIVITY_BAR_WIDTH))
            .h_full()
            .flex()
            .flex_col()
            .child(div().flex_1().min_h(px(0.)).child(self.slot_rail(
                PanelSlot::RightTop,
                false,
                p,
            )))
            .child(div().flex_1().min_h(px(0.)).child(self.slot_rail(
                PanelSlot::RightBottom,
                true,
                p,
            )))
            .into_any_element()
    }
}
