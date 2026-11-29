//! Блочный поток: схлопывание полей, струны, переупорядочение, ширина содержащего блока.

pub(crate) mod available_height;
pub(crate) mod available_width;
pub mod containing;
pub(crate) mod inline_splits;
pub(crate) mod legend;
mod margin_edges;
pub(crate) mod margin_height;
mod margin_inline_boxes;
pub mod margins;
pub(super) mod ratio_basis;
pub mod reorder;
pub(crate) mod sizing;
pub mod struts;
pub(crate) mod vertical_flow_margins;

/// Mark a flex box a builder makes itself, outside the style mapping, to
/// hold the block-level content of a block container (a list item's
/// content column, a cell's content, a float's band): it is that block
/// container for its children (taffy `Style::block_container`). A box built
/// from an element style takes the mark from its display instead
/// (`paint::apply` `layout_display`).
pub(crate) fn anonymous_block(mut d: gpui::Div) -> gpui::Div {
    gpui::Styled::style(&mut d).block_container = Some(true);
    d
}
