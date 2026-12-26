//! Блочный поток: схлопывание полей, струны, переупорядочение, ширина содержащего блока.

pub mod available_height;
pub mod available_width;
pub mod containing;
pub mod inline_splits;
pub mod legend;
mod margin_edges;
pub mod margin_height;
mod margin_inline_boxes;
pub mod margins;
pub(super) mod ratio_basis;
pub mod reorder;
pub mod sizing;
pub mod struts;
pub mod vertical_flow_margins;

/// Mark a flex box a builder makes itself, outside the style mapping, to
/// hold the block-level content of a block container (a list item's
/// content column, a cell's content, a float's band): it is that block
/// container for its children (taffy `Style::block_container`). A box built
/// from an element style takes the mark from its display instead
/// (`paint::apply` `layout_display`). An anonymous box inherits the flow of
/// the box it continues (CSS 2.1 §9.2.1.1): `flow` is that box's block flow
/// (`flow_axes`), given to layout like every element box's, so the block
/// axis of a vertical flow is known there too. It is never the containing
/// block of an absolutely positioned box: an element is (section 10.1).
pub(crate) fn anonymous_block(mut d: gpui::Div, flow: [bool; 3]) -> gpui::Div {
    let style = gpui::Styled::style(&mut d);
    style.block_container = Some(true);
    style.block_flow = Some(flow);
    style.position = Some(gpui::Position::Static);
    d
}

/// The block flow of a box for layout (`gpui::Style::block_flow`): vertical,
/// block-reversed, inline-reversed.
pub fn flow_axes(c: &crate::style::computed::Computed) -> [bool; 3] {
    let vertical = c.wm().vertical();
    let axes = c.wm().reversed_axes();
    [vertical, vertical && axes[0], axes[usize::from(vertical)]]
}
