//! Size of a DOM node: the document holds one per node and layout copies its
//! node lists (prepared child lists, float hosts, children snapshots), so
//! every inline byte counts several times per node.

use crate::dom::{Element, Marks, Node};

/// Rare parts live out of line (`hover`, `first_letter`, `first_line`,
/// `Marks::inline_cb`, `shape_flow`, `lead`: 232 of 504 bytes inline); a new
/// inline field must earn its place against this bound, as rustc's
/// `static_assert_size!` guards its hot types.
#[test]
fn a_node_stays_within_its_size() {
    use std::mem::size_of;
    assert!(size_of::<Element>() <= 272, "{}", size_of::<Element>());
    assert!(size_of::<Node>() <= 272, "{}", size_of::<Node>());
    assert!(size_of::<Marks>() <= 88, "{}", size_of::<Marks>());
}
