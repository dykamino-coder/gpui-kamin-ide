//! KaminIDE patch: the sizes a host sets on the only item of a wrapper row once
//! the containing block of the item is known. The row stands for no box of the
//! document, so a percentage of the item refers to that block, not to the row.

use super::super::{LayoutId, NodeContext, TaffyLayoutEngine};
use super::LayoutMeasurement;
use crate::Pixels;
use taffy::util::{MaybeResolve, ResolveOrZero};
use taffy::{NodeId, SharedStyle, TaffyTree};

/// Give the `child` the `requested` style with every percentage that refers to
/// the inline size of the containing block (CSS 2 sections 8.3, 8.4, 10.2,
/// 10.4) computed from `basis`, in native units.
fn resolve(
    tree: &mut TaffyTree<NodeContext>,
    child: NodeId,
    requested: &SharedStyle,
    basis: f32,
) -> bool {
    let mut style = taffy::Style::clone(requested);
    {
        let _calc = tree.calc_scope();
        let calc = &taffy::tree::calc_value;
        let width = &mut style.size.width;
        if let Some(v) = width.maybe_resolve(Some(basis), calc) {
            *width = taffy::style_helpers::length(v);
        }
        for limit in [&mut style.min_size.width, &mut style.max_size.width] {
            if let Some(v) = limit.maybe_resolve(Some(basis), calc) {
                *limit = taffy::style_helpers::length(v);
            }
        }
        let margin = &mut style.margin;
        let inset = &mut style.inset;
        for side in [
            &mut margin.left,
            &mut margin.right,
            &mut margin.top,
            &mut margin.bottom,
            &mut inset.left,
            &mut inset.right,
        ] {
            if let Some(v) = side.maybe_resolve(Some(basis), calc) {
                *side = taffy::style_helpers::length(v);
            }
        }
        let padding = &mut style.padding;
        for side in [
            &mut padding.left,
            &mut padding.right,
            &mut padding.top,
            &mut padding.bottom,
        ] {
            *side = taffy::style_helpers::length(side.resolve_or_zero(Some(basis), calc));
        }
    }
    // The row is no flex container of the document: a wide item overflows it.
    style.flex_shrink = 0.0;
    tree.set_style(child, style).is_ok()
}

impl TaffyLayoutEngine {
    /// Compute the percentages of the `index`-th child of `parent` from the
    /// inline size `basis` (logical pixels) of its containing block. Each call
    /// starts from the style the frame requested.
    pub fn resolve_child_percentages(
        &mut self,
        parent: LayoutId,
        index: usize,
        basis: Pixels,
        scale_factor: f32,
    ) -> bool {
        let Ok(child) = self.taffy.child_at_index(parent.into(), index) else {
            return false;
        };
        self.keep_requested_style(child);
        let Some(requested) = self.requested_style(child) else {
            return false;
        };
        resolve(&mut self.taffy, child, &requested, basis.0 * scale_factor)
    }
}

impl LayoutMeasurement {
    /// Cap the margin-box inline size of the root's `index`-th child in this
    /// copy only (see [`TaffyLayoutEngine::cap_child_outer_width`]).
    pub fn cap_child_outer_width(&mut self, index: usize, width: Pixels) -> bool {
        super::super::cap_child_outer_width(
            &mut self.tree,
            self.root,
            index,
            width.0 * self.scale_factor,
        )
    }

    /// Compute the percentages of the root's `index`-th child in this copy only
    /// (see [`TaffyLayoutEngine::resolve_child_percentages`]).
    pub fn resolve_child_percentages(&mut self, index: usize, basis: Pixels) -> bool {
        let Ok(child) = self.tree.child_at_index(self.root, index) else {
            return false;
        };
        if self.requested.as_ref().is_none_or(|(node, _)| *node != child) {
            let Ok(style) = self.tree.shared_style(child) else {
                return false;
            };
            self.requested = Some((child, style));
        }
        let Some((_, requested)) = &self.requested else {
            return false;
        };
        resolve(&mut self.tree, child, requested, basis.0 * self.scale_factor)
    }
}