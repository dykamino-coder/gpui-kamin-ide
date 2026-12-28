//! The tile of a tool and the column of tiles of a slot.

use gpui::prelude::*;
use gpui::{Div, SharedString, Stateful, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use super::{gestures::tool_gestures, glyphs::tool_glyph_group_hover};
use crate::activity::{PanelSlot, PanelState, lookup_any};
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::probe::registry::{bounds_of, probe_area};
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::glide::{Axis, Ground, Strip};

/// The side of a tile at the left and at the right edge of the window.
pub(crate) const LEFT_SIDE: f32 = 42.0;
pub(crate) const RIGHT_SIDE: f32 = 40.0;

/// The side of a tile and the gap between two.
pub(crate) fn step(slot: PanelSlot) -> (f32, f32) {
    match slot {
        PanelSlot::Sidebar => (LEFT_SIDE, m::SPACE_2),
        _ => (RIGHT_SIDE, 6.0),
    }
}

/// The buttons of the strip that holds the slot: one highlight for all of them.
pub(crate) fn strip(slot: PanelSlot) -> Strip {
    let name = match slot {
        PanelSlot::Sidebar => "left-rail",
        _ => "right-rail",
    };
    Strip::new(name, Axis::Down, m::RADIUS_ITEM)
}

/// A square button with the icon of a tool. The active one keeps its ground
/// under the pointer; the one that is dragged fades until it is dropped.
#[allow(clippy::too_many_arguments)]
pub(crate) fn tile_button(
    id: SharedString,
    icon: &str,
    label: String,
    side: f32,
    active: bool,
    dragged: bool,
    strip: Strip,
    p: &Palette,
) -> Stateful<Div> {
    let (hover_bg, bright) = (rgba(p.raise), rgba(p.text_primary));
    let color = if active {
        bright
    } else {
        rgba(p.text_secondary)
    };
    let key = id.clone();
    let tile = div()
        .id(id.clone())
        .group(id.clone())
        .size(px(side))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::beside(label))
        .when(active, |b| b.bg(rgba(p.bg_surface)))
        .when(dragged, |b| b.opacity(0.3))
        .child(tool_glyph_group_hover(icon, 19.0, 18.0, color, id, bright));
    // Both slots of the right strip have an active one, so each has its ground
    let ground = if active {
        Ground::Own
    } else {
        Ground::Hover(hover_bg)
    };
    strip.cell(tile, key, ground)
}

/// The tools of a slot, one under another. `drop_index` is where a dragged
/// tool would stand.
pub(crate) fn tool_tiles(
    slot: PanelSlot,
    state: &PanelState,
    active: Option<&str>,
    drop_index: Option<usize>,
    dragging: Option<&str>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> Div {
    let (side, gap) = step(slot);
    let gap_at = |i| (drop_index == Some(i)).then(|| drop_placeholder(side, side, p));
    let mut list = div().flex().flex_col().items_center().w_full().gap(px(gap));
    let mut row = 0;
    for (index, id) in state.pinned.iter().enumerate() {
        list = list.children(gap_at(index));
        // The extension of a tool may not have registered it yet.
        let Some((label, icon)) = lookup_any(id) else {
            continue;
        };
        let key = SharedString::from(format!("rail-{}-{id}", slot.as_str()));
        let first = first_tile_key(slot);
        // The first tile gives the top, the others stand at an even step.
        let middle = (side + gap) * row as f32 + side / 2.0;
        let tile = tile_button(
            key.clone(),
            &icon,
            label,
            side,
            active == Some(id.as_str()),
            dragging == Some(id.as_str()),
            strip(slot),
            p,
        )
        .when(row == 0, |t| t.child(probe_area(first)));
        let tile = tool_gestures(tile, slot, id, index, tx, move |at| {
            bounds_of(first).is_some_and(|[_, top, _, _]| f32::from(at.y) > top + middle)
        });
        list = list.child(tile.focus_ring(&key, m::RADIUS_ITEM, rgba(p.accent_primary)));
        row += 1;
    }
    list.children(gap_at(state.pinned.len()))
}

fn first_tile_key(slot: PanelSlot) -> &'static str {
    match slot {
        PanelSlot::Sidebar => "activity-tile",
        PanelSlot::RightTop => "rail-tile-right-top",
        PanelSlot::RightBottom => "rail-tile-right-bottom",
        _ => "rail-tile-other",
    }
}

/// The empty place where a dragged tool would stand.
pub(crate) fn drop_placeholder(width: f32, height: f32, p: &Palette) -> Div {
    div()
        .flex_shrink_0()
        .w(px(width))
        .h(px(height))
        .rounded(px(m::RADIUS_SM))
        .border_1()
        .border_dashed()
        .border_color(tint(rgba(p.accent_primary), 0.7))
        .bg(tint(rgba(p.accent_primary), 0.14))
}
