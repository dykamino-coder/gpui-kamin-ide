//! The layout work of a frame as a journal field (`layout_engine`).

use serde_json::{Value, json};

/// The layout work of the frame (`gpui::LayoutWork`): nodes made, claimed
/// with their caches, measured, the Taffy cache's answers, nested engines,
/// and inclusive times while a report reads them.
pub(in crate::why) fn layout_engine(w: &gpui::LayoutWork) -> Value {
    let ms = |ns: u64| ns as f64 / 1e6;
    json!({
        "nodes_created": w.nodes_created, "nodes_recycled": w.nodes_recycled,
        "nodes_claimed": w.nodes_claimed, "nodes_claimed_whole": w.nodes_claimed_whole,
        "measures_performed": w.measures_performed, "measures_probed": w.measures_probed,
        "cache_leaf_hits": w.cache.leaf_hits, "cache_leaf_misses": w.cache.leaf_misses,
        "cache_parent_hits": w.cache.parent_hits, "cache_parent_misses": w.cache.parent_misses,
        "layouts": w.layouts, "nested_layouts": w.nested_layouts,
        "nested_in_layout": w.nested_in_layout,
        "layout_ms": ms(w.layout_ns), "measure_ms": ms(w.measure_ns),
        "nested_ms": ms(w.nested_ns), "nested_in_layout_ms": ms(w.nested_in_layout_ns),
        "nodes_created_in_layout": w.nodes_created_in_layout,
        "nodes_created_nested": w.nodes_created_nested,
        "measured_unkeyed": w.measured_unkeyed, "measured_keys_off": w.measured_keys_off,
        "keyed_unclaimed": w.keyed_unclaimed, "nodes_retired": w.nodes_retired,
        "stale_drops": w.stale_drops, "captures_refused": w.captures_refused,
        "whole_claims_refused": w.whole_claims_refused,
    })
}
