//! KaminIDE patch: an out-of-flow node takes its static position from an in-flow node of the
//! same tree, read by its containing block's positioning pass (taffy `KaminStaticSource`).

use super::*;

/// Which edge of an out-of-flow box's margin box meets its static-position area in one axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StaticEdge {
    /// The start (left/top) edge meets the area's start.
    Start,
    /// The box is centred in the area.
    Center,
    /// The end (right/bottom) edge meets the area's end.
    End,
}

/// One physical axis of a static position read from a source node.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StaticAxis {
    /// Where in the source's extent the static point lies (0 start, 1 end), unless `whole`.
    pub at: f32,
    /// The source's whole extent is the alignment area (css-align-3 §justify-abspos).
    pub whole: bool,
    /// The edge of the box that meets the area.
    pub edge: StaticEdge,
    /// `safe` self-alignment: the edge to use instead when the box overflows the area.
    pub safe: Option<StaticEdge>,
}

impl StaticAxis {
    /// The box's `edge` meets the point at fraction `at` of the source's extent.
    pub const fn point(at: f32, edge: StaticEdge) -> Self {
        Self { at, whole: false, edge, safe: None }
    }
}

/// The static position of an out-of-flow node, read from in-flow `source` once laid out.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StaticSource {
    /// The in-flow node marking where the box would have been.
    pub source: LayoutId,
    /// The key of the `MeasuredStaticPosition` the source leaf's measurement published: its
    /// `rect` is the static-position rectangle instead of the source's border box.
    pub measured: Option<usize>,
    /// The horizontal axis.
    pub x: StaticAxis,
    /// The vertical axis.
    pub y: StaticAxis,
}

fn edge(edge: StaticEdge) -> taffy::AxisStaticEdge {
    match edge {
        StaticEdge::Start => taffy::AxisStaticEdge::Start,
        StaticEdge::Center => taffy::AxisStaticEdge::Center,
        StaticEdge::End => taffy::AxisStaticEdge::End,
    }
}

fn axis(axis: StaticAxis) -> taffy::KaminStaticAxis {
    taffy::KaminStaticAxis {
        at: axis.at,
        whole: axis.whole,
        align: taffy::AxisStaticAlign {
            keyword: edge(axis.edge),
            safety: if axis.safe.is_some() {
                taffy::AlignmentSafety::Safe
            } else {
                taffy::AlignmentSafety::Default
            },
            fallback: edge(axis.safe.unwrap_or(axis.edge)),
        },
    }
}

/// The published static-position rectangle `key` of a leaf, in logical pixels of its content box.
pub(super) fn measured_rect(context: &NodeContext, key: usize) -> Option<[f32; 4]> {
    let rect = context.static_positions.iter().find(|p| p.key == key)?.rect;
    Some([rect.origin.x.0, rect.origin.y.0, rect.size.width.0, rect.size.height.0])
}

impl TaffyLayoutEngine {
    /// Give `id` the static position of `source` (or its own with `None`); a change dirties
    /// the node so its containing block positions it again. `scale` converts a measured
    /// rectangle's logical pixels to layout units.
    pub fn set_static_source(&mut self, id: LayoutId, source: Option<StaticSource>, scale: f32) {
        self.taffy.kamin_set_static_source(
            id.into(),
            source.map(|s| taffy::KaminStaticSource {
                source: s.source.into(),
                measured: s.measured.map(|key| taffy::KaminMeasuredStatic { key, scale }),
                x: axis(s.x),
                y: axis(s.y),
            }),
        );
    }

    /// Whether the last layout placed `id` at its source: false without a source, or when
    /// the source lies outside the subtree of the box's containing block.
    pub fn static_source_applied(&self, id: LayoutId) -> bool {
        self.taffy.kamin_static_source_applied(id.into())
    }
}

#[cfg(test)]
#[path = "static_source_tests.rs"]
mod tests;
