//! Normalize native block layout into logical axes without replacing its BFC, float or margin rules.
mod geometry;
mod style;
mod tree;

use crate::{
    BlockContext, BlockFlow, CoreStyle, LayoutBlockContainer, LayoutInput, LayoutOutput, NodeId,
};

/// Compute native CSS block layout with optional writing-mode normalization.
pub fn compute_block_layout(
    tree: &mut impl LayoutBlockContainer,
    node: NodeId,
    inputs: LayoutInput,
    block_ctx: Option<&mut BlockContext<'_>>,
) -> LayoutOutput {
    let flow = tree.get_block_container_style(node).block_flow();
    // KaminIDE patch: an identity projection needs no recursive FlowTree frames.
    // Orthogonal children and direction overrides still need the adapter's BFC rules.
    if let Some(flow) = flow.filter(|flow| !identity(tree, node, *flow)) {
        compute(tree, node, inputs, flow, block_ctx)
    } else {
        super::block::compute_block_layout_normalized(tree, node, inputs, block_ctx)
    }
}

/// Whether `flow` and every child flow are the default horizontal LTR mapping, so the
/// logical-axis adapter can be bypassed without changing results.
fn identity(tree: &impl LayoutBlockContainer, node: NodeId, flow: BlockFlow) -> bool {
    if flow != BlockFlow::default()
        || tree.get_core_container_style(node).direction() != crate::Direction::Ltr
    {
        return false;
    }
    tree.child_ids(node).all(|child| {
        let style = tree.get_core_container_style(child);
        style.direction() == crate::Direction::Ltr
            && style.block_flow().map_or(true, |child_flow| !child_flow.vertical && !child_flow.block_reverse)
    })
}

/// KaminIDE patch: Compute block layout through a logical-axis tree adapter.
// KaminIDE patch: кадр адаптера не должен занимать стек при тождественном отображении.
#[inline(never)]
pub(super) fn compute(
    tree: &mut impl LayoutBlockContainer,
    node: NodeId,
    inputs: LayoutInput,
    flow: BlockFlow,
    block_ctx: Option<&mut BlockContext<'_>>,
) -> LayoutOutput {
    let border = flow.mirror_border(&*tree, node, inputs);
    let mut logical = self::tree::FlowTree::new(tree, flow);
    let output = super::block::compute_block_layout_normalized(
        &mut logical,
        node,
        flow.input(inputs),
        block_ctx,
    );
    logical.finish(output.size);
    flow.output(output, border)
}

impl BlockFlow {
    /// KaminIDE patch: the physical border of `node` laid out with `inputs` (percentages of the
    /// containing block's inline size, CSS 2.1 §8.5) when this flow's block axis runs right to
    /// left: the padding box its scrollable overflow is mirrored in (`BlockFlow::output`).
    pub(super) fn mirror_border(
        self,
        tree: &impl crate::LayoutPartialTree,
        node: NodeId,
        inputs: LayoutInput,
    ) -> crate::Rect<f32> {
        if !self.block_reverse {
            return crate::Rect::ZERO;
        }
        border_of(tree, node, inputs)
    }
}

/// The border of `node` resolved against the inline size of its containing block.
fn border_of(tree: &impl crate::LayoutPartialTree, node: NodeId, inputs: LayoutInput) -> crate::Rect<f32> {
    use crate::tree::LayoutPartialTreeExt;
    use crate::util::ResolveOrZero;
    let style = tree.get_core_container_style(node);
    let inline = if style.block_flow().is_some_and(|flow| flow.vertical) {
        inputs.parent_size.height
    } else {
        inputs.parent_size.width
    };
    style.border().resolve_or_zero(inline, |val, basis| tree.calc(val, basis))
}
