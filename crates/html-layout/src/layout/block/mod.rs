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
