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

const SIDE: f32 = 32.0;
const GAP: f32 = 2.0;

/// A square button with the icon of a tool. The active one keeps its tint
/// under the pointer; the one that is dragged fades until it is dropped.
pub(crate) fn tile_button(
    id: SharedString,
    icon: &str,
    label: String,
    active: bool,
    dragged: bool,
    p: &Palette,
) -> Stateful<Div> {
    let (hover_bg, bright) = (tint(rgba(p.bg_surface), 0.5), rgba(p.text_primary));
    let color = if active { bright } else { rgba(p.text_muted) };
    div()
        .id(id.clone())
        .group(id.clone())
        .size(px(SIDE))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip(label))
        .map(|b| match active {
            true => b.bg(tint(rgba(p.accent_primary), 0.16)),
            false => b.hover(move |s| s.bg(hover_bg)),
        })
        .when(dragged, |b| b.opacity(0.3))
        .child(tool_glyph_group_hover(icon, 18.0, 18.0, color, id, bright))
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
    let gap_at = |i| (drop_index == Some(i)).then(|| drop_placeholder(SIDE, SIDE, p));
    let mut list = div().flex().flex_col().items_center().w_full().gap(px(GAP));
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
        let middle = (SIDE + GAP) * row as f32 + SIDE / 2.0;
        let tile = tile_button(
            key.clone(),
            &icon,
            label,
            active == Some(id.as_str()),
            dragging == Some(id.as_str()),
            p,
        )
        .when(row == 0, |t| t.relative().child(probe_area(first)));
        let tile = tool_gestures(tile, slot, id, index, tx, move |at| {
            bounds_of(first).is_some_and(|[_, top, _, _]| f32::from(at.y) > top + middle)
        });
        list = list.child(tile.focus_ring(&key, m::RADIUS_SM, rgba(p.accent_primary)));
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
