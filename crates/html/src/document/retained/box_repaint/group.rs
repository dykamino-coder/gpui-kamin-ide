//! Repaint a box and its decorations as one composition group.

use gpui::{App, Window};

/// Paint box `owner`, all its group holds, again with its decorations
/// (`gpui::Window::rerecord_layer_group`): its own paint, then each
/// decoration in the box layout gives it from the padding box, as the box's
/// child elements paint them. `None`, the layer unchanged, when the group
/// cannot take it, or layout would place a decoration otherwise: the box's
/// recording knew no unrounded box equal to its snapped one, a decoration's
/// box is off the device grid, or the box clips its children. The error
/// names the reason for the DevTools `why` journal.
pub(super) fn paint(
    window: &mut Window,
    cx: &mut App,
    layer: &gpui::LayerHandle,
    owner: u32,
    style: &gpui::Style,
    mut painters: crate::paint::decorations::Painters,
) -> Result<(), &'static str> {
    let mut why =
        "the layer refused the group's new paint (no group root, or it does not fit the group)";
    let painted = window.rerecord_layer_group(layer, owner, cx, |window, cx, bounds, exact| {
        if !painters.is_empty() {
            if exact != Some(bounds) {
                why = "the recording knew no unrounded box equal to the snapped one";
                return None;
            }
            if style.overflow_mask_snapped(bounds, window).is_some() {
                why = "the box clips its decorations";
                return None;
            }
        }
        style.paint_box(bounds, window, cx);
        if painters.is_empty() {
            return Some(());
        }
        let edges = style.border_widths.to_pixels(window.rem_size());
        let padding = gpui::Bounds::from_corners(
            gpui::point(bounds.left() + edges.left, bounds.top() + edges.top),
            gpui::point(bounds.right() - edges.right, bounds.bottom() - edges.bottom),
        );
        let painted = painters.paint(padding, window.scale_factor(), window);
        if painted.is_none() {
            why = "a decoration's box is off the device grid";
        }
        painted
    });
    painted.ok_or(why)
}
