//! One slot's part of the strip at the right edge of the window.

use crate::activity::{PanelSlot, PanelState};
use crate::host_link::ShellEvent;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The pinned tools of the slot and its menu; those of the bottom slot stand at
/// the lower end, the menu above them. `shown`: the panel is on the screen, so
/// its tool is marked as the open one.
pub(crate) fn rail(
    slot: PanelSlot,
    state: &PanelState,
    // Индекс вставки при драге над этим слотом + id перетаскиваемого тула
    drop_index: Option<usize>,
    dragging: Option<&str>,
    p: &Palette,
    shown: bool,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let bottom = slot == PanelSlot::RightBottom;
    let mut r = div()
        .flex_shrink_0()
        .w(px(m::RIGHT_RAIL_WIDTH))
        .h_full()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.0))
        .py(px(9.0))
        // The strip takes a dropped tool as its panel does
        .relative()
        .children(crate::ui::drop_hint::card_drop_r(
            drop_index.is_some(),
            false,
            m::RADIUS_MD,
            p,
        ))
        .child(crate::probe::registry::probe_area(match slot {
            PanelSlot::RightTop => "rail-right-top",
            PanelSlot::RightBottom => "rail-right-bottom",
            _ => "rail-other",
        }));
    if bottom {
        r = r.justify_end();
    }

    let list = crate::ui::activity::tile::tool_tiles(
        slot,
        state,
        state.active.as_deref().filter(|_| shown),
        drop_index,
        dragging,
        p,
        tx,
    );

    let picker = crate::ui::slot_tabs::dots(slot, bottom, tx, p);

    if bottom {
        r = r.child(picker).child(list);
    } else {
        r = r.child(list).child(picker);
    }
    r.into_any_element()
}
