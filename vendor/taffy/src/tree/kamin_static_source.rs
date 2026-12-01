//! KaminIDE patch: the static-position rectangle of an out-of-flow box read from a laid-out
//! in-flow node (css-position-3 §static-position rectangle).
//!
//! The host keeps an out-of-flow box as a direct child of its containing block (its paint
//! order and clip are the containing block's) and marks where the box would have been in flow
//! with a source node. The containing block's positioning pass runs after its own in-flow
//! layout, so the source's final geometry is known there: the box is placed in layout, not by
//! moving it afterwards (Blink `OutOfFlowLayoutPart::Run` lays out the candidates its flow
//! layout collected in the same way).

use crate::geometry::{Line, Point};
use crate::tree::{AxisStaticAlign, AxisStaticPosition, NodeId};

/// How one physical axis of an out-of-flow box aligns to its source's extent in that axis.
#[derive(Debug, Copy, Clone, PartialEq)]
pub struct KaminStaticAxis {
    /// Where in the source's extent the static point lies (0 = start, 1 = end) when `whole`
    /// is false.
    pub at: f32,
    /// The whole extent of the source is the alignment area: self-alignment in the
    /// static-position rectangle (css-align-3 §justify-abspos, §align-abspos).
    pub whole: bool,
    /// The alignment of the box's margin box in the area.
    pub align: AxisStaticAlign,
}

impl KaminStaticAxis {
    /// The static position in this axis of a source spanning `start..start + extent`.
    pub fn resolve(&self, start: f32, extent: f32) -> AxisStaticPosition {
        let area = if self.whole {
            Line { start, end: start + extent }
        } else {
            let point = start + extent * self.at;
            Line { start: point, end: point }
        };
        AxisStaticPosition { area, align: self.align }
    }
}

/// Where an out-of-flow box takes its static position from.
#[derive(Debug, Copy, Clone, PartialEq)]
pub struct KaminStaticSource {
    /// The in-flow node whose border box is the static-position rectangle.
    pub source: NodeId,
    /// The horizontal axis.
    pub x: KaminStaticAxis,
    /// The vertical axis.
    pub y: KaminStaticAxis,
}

impl KaminStaticSource {
    /// The static position for a source whose border box starts at `origin` (relative to the
    /// containing block's border box) and has `size`.
    pub fn resolve(&self, origin: Point<f32>, size: crate::geometry::Size<f32>) -> Point<AxisStaticPosition> {
        Point { x: self.x.resolve(origin.x, size.width), y: self.y.resolve(origin.y, size.height) }
    }
}
