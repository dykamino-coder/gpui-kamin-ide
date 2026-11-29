//! Boxes of the out-of-flow children of a table box.

use super::super::context::TableGeom;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;

/// Out-of-flow children are boxes of the table box itself, not of its grid
/// (`anon::table_out_of_flow`): laid out against its padding box and painted
/// after its in-flow content.
pub(super) async fn out_of_flow(
    stk: &mut reblessive::Stk,
    geom: &TableGeom<'_>,
    opts: &RenderOpts,
) -> Vec<AnyElement> {
    let nodes = crate::layout::table::anon::table_out_of_flow(&geom.e.children);
    if nodes.is_empty() {
        return Vec::new();
    }
    opts.cx
        .contracts
        .build
        .blocks_stack(stk, &nodes, geom.inherited, opts)
        .await
}
