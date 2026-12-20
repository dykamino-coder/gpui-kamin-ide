//! Measure a copied native subtree while the Window layout engine is borrowed by a parent.
//! Styles and cache state are independent; actual element measurement callbacks are shared.

use super::{AvailableSpace, EXPECT_MESSAGE, LayoutId, NodeContext, TaffyLayoutEngine};
use crate::{App, Pixels, Size, Window, size};
use taffy::{LayoutInput, LayoutOutput, NodeId, Style, TaffyTree};

#[path = "visible_baselines.rs"]
mod visible_baselines;

#[path = "physical_measurement.rs"]
mod physical_measurement;

#[path = "visible_baselines_x.rs"]
mod visible_baselines_x;

/// Independently cached measurement of an element subtree in the current layout phase.
/// Consume it before the window begins a new frame; element callbacks are shared.
pub struct LayoutMeasurement {
    tree: TaffyTree<NodeContext>,
    root: NodeId,
    scale_factor: f32,
    /// KaminIDE patch: the copy of a served stub (`crate::solved`), described:
    /// it holds nothing, and measuring it is a miss.
    served: Option<String>,
}

impl TaffyLayoutEngine {
    pub fn snapshot_measurement(&self, root: LayoutId, scale_factor: f32) -> LayoutMeasurement {
        let (tree, root) = copy_tree(&self.taffy, root.into());
        LayoutMeasurement {
            tree,
            root,
            scale_factor,
            served: None,
        }
    }
}

impl LayoutMeasurement {
    /// KaminIDE patch: the copy of a served stub `what` (`crate::solved`): one
    /// empty box. A served frame measures nothing; measuring it is a miss.
    pub(crate) fn served(scale_factor: f32, what: String) -> Self {
        let mut tree = TaffyTree::with_capacity(1);
        tree.disable_rounding();
        let root = tree.new_leaf(Style::default()).expect(EXPECT_MESSAGE);
        LayoutMeasurement { tree, root, scale_factor, served: Some(what) }
    }
}

/// A tree holding a copy of the subtree of `root`, with room for exactly its nodes:
/// a page keeps one copy per measured subtree, most of them a few nodes.
fn copy_tree(source: &TaffyTree<NodeContext>, root: NodeId) -> (TaffyTree<NodeContext>, NodeId) {
    let mut tree = TaffyTree::with_capacity(subtree_nodes(source, root));
    tree.disable_rounding();
    // The copied styles carry the engine tree's `calc()` handles.
    tree.share_calc_registry(source);
    let root = copy_subtree(source, &mut tree, root);
    (tree, root)
}

// KaminIDE patch: keep the optional stacker feature optional.
#[cfg_attr(feature = "stacker", stacksafe::stacksafe)]
fn subtree_nodes(source: &TaffyTree<NodeContext>, node: NodeId) -> usize {
    let children = source.children_slice(node);
    1 + children
        .iter()
        .map(|&child| subtree_nodes(source, child))
        .sum::<usize>()
}

// KaminIDE patch: keep the optional stacker feature optional.
#[cfg_attr(feature = "stacker", stacksafe::stacksafe)]
fn copy_subtree(
    source: &TaffyTree<NodeContext>,
    target: &mut TaffyTree<NodeContext>,
    node: NodeId,
) -> NodeId {
    let children: Vec<_> = source
        .children(node)
        .expect(EXPECT_MESSAGE)
        .into_iter()
        .map(|child| copy_subtree(source, target, child))
        .collect();
    let copy = target
        .new_with_children(source.shared_style(node).expect(EXPECT_MESSAGE), &children)
        .expect(EXPECT_MESSAGE);
    if let Some(context) = source.get_node_context(node) {
        target
            .set_node_context(copy, Some(context.clone()))
            .expect(EXPECT_MESSAGE);
    }
    copy
}

impl LayoutMeasurement {
    /// Cap the margin-box inline size of the root's `index`-th child in this
    /// copy only (see [`TaffyLayoutEngine::cap_child_outer_width`]).
    pub fn cap_child_outer_width(&mut self, index: usize, width: Pixels) -> bool {
        super::cap_child_outer_width(
            &mut self.tree,
            self.root,
            index,
            width.0 * self.scale_factor,
        )
    }

    /// Measure logical CSS size and content baseline sets without paint rounding.
    /// Callbacks have the same restrictions as ordinary native layout callbacks.
    // KaminIDE patch: native measure callbacks are stack-safe values; enter the
    // stack-safe context like `TaffyLayoutEngine::compute_layout`.
    #[cfg_attr(feature = "stacker", stacksafe::stacksafe)]
    pub fn measure(
        &mut self,
        available: Size<AvailableSpace>,
        window: &mut Window,
        cx: &mut App,
    ) -> (Size<Pixels>, Option<Pixels>, Option<Pixels>) {
        if let Some(what) = &self.served {
            crate::solved::miss(|| format!("measurement of the copy of {what}"));
        }
        let scale = self.scale_factor;
        let available = taffy::Size {
            width: to_native(available.width, scale),
            height: to_native(available.height, scale),
        };
        self.tree
            .compute_layout_with_measure(self.root, available, |input, _, context, style| {
                leaf(input, context, style, scale, window, cx)
            })
            .expect(EXPECT_MESSAGE);
        let output = self
            .tree
            .computed_layout_output(self.root)
            .expect(EXPECT_MESSAGE)
            .expect("the subtree completed full layout");
        (
            size(
                Pixels(output.size.width / scale),
                Pixels(output.size.height / scale),
            ),
            output.baselines.first.map(|value| Pixels(value / scale)),
            output.baselines.last.map(|value| Pixels(value / scale)),
        )
    }
}

fn to_native(value: AvailableSpace, scale: f32) -> taffy::AvailableSpace {
    match value {
        AvailableSpace::Definite(value) => taffy::AvailableSpace::Definite(value.0 * scale),
        AvailableSpace::MinContent => taffy::AvailableSpace::MinContent,
        AvailableSpace::MaxContent => taffy::AvailableSpace::MaxContent,
    }
}

pub(super) fn leaf(
    input: LayoutInput,
    mut context: Option<&mut NodeContext>,
    style: &Style,
    scale: f32,
    window: &mut Window,
    cx: &mut App,
) -> LayoutOutput {
    let performed = matches!(input.run_mode, taffy::RunMode::PerformLayout);
    // The full layout of a leaf measured with a kept function is compared
    // with the one it replaces (`TaffyLayoutEngine::remeasured`).
    let mut before = None;
    if performed {
        if let Some(context) = context.as_deref_mut() {
            let old = (
                std::mem::take(&mut context.static_positions),
                context.layout_lines.take(),
                context.layout_lines_x.take(),
                std::mem::take(&mut context.layout_lines_x_from_right),
                context.performed_size,
            );
            if context.kept {
                before = Some(old);
            }
        }
    }
    taffy::compute_leaf_layout(input, style, taffy::tree::calc_value, |known, available| {
        crate::frame_perf::LAYOUT_MEASURES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let _timer = super::MeasureTimer(std::time::Instant::now());
        let Some(context) = context else {
            return taffy::Size::default().into();
        };
        let known = Size {
            width: known.width.map(|value| Pixels(value / scale)),
            height: known.height.map(|value| Pixels(value / scale)),
        };
        let from_native = |value| match value {
            taffy::AvailableSpace::Definite(value) => {
                AvailableSpace::Definite(Pixels(value / scale))
            }
            taffy::AvailableSpace::MinContent => AvailableSpace::MinContent,
            taffy::AvailableSpace::MaxContent => AvailableSpace::MaxContent,
        };
        let available = size(from_native(available.width), from_native(available.height));
        let mut geometry = super::MeasuredBox::from_native(input.parent_size, style, scale);
        geometry.intrinsic_axis = if input.run_mode == taffy::RunMode::ComputeSize {
            match input.axis {
                taffy::RequestedAxis::Horizontal => Some(crate::Axis::Horizontal),
                taffy::RequestedAxis::Vertical => Some(crate::Axis::Vertical),
                taffy::RequestedAxis::Both => None,
            }
        } else { None };
        if performed {
            geometry.fixed = Size {
                width: input.known_dimensions.width.is_some(),
                height: input.known_dimensions.height.is_some(),
            };
        }
        crate::solved::count(|work| match performed {
            true => work.measures_performed += 1,
            false => work.measures_probed += 1,
        });
        // What a measure makes is named in a scope of its own (`crate::solved`).
        let _scope = crate::solved::enter_measure();
        let measured = context.measure.borrow_mut().measure(known, available, geometry, window, cx);
        let output = measured.to_native(scale);
        // Intrinsic probes must not replace metadata belonging to a cached full layout.
        if performed {
            // KaminIDE patch: the measure keeps what only the performed layout tells.
            context.measure.borrow_mut().performed(&measured);
            let size = output.size;
            if let Some((positions, lines, lines_x, from_right, old_size)) = &before {
                context.remeasured |= *old_size != size
                    || *positions != measured.static_positions
                    || lines.as_deref() != measured.lines_y.as_deref()
                    || lines_x.as_deref() != measured.lines_x.as_deref()
                    || *from_right != measured.x_from_right;
            }
            context.static_positions = measured.static_positions;
            context.layout_lines = measured.lines_y.map(Vec::into_boxed_slice);
            context.layout_lines_x = measured.lines_x.map(Vec::into_boxed_slice);
            context.layout_lines_x_from_right = measured.x_from_right;
            context.performed_size = size;
        }
        output
    })
}

#[cfg(test)]
#[path = "measurement_tests.rs"]
mod tests;
