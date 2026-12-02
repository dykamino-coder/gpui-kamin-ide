//! The static position of a block probe as a layout source: the containing block places the
//! out-of-flow box in its own OOF pass from the already laid-out probe (css-position-3
//! §static-position rectangle) instead of shifting it in prepaint.

use super::super::Spot;
use super::super::metrics::static_rect::LineGeometry;
use gpui::{StaticAxis, StaticEdge, StaticSource, Window};

/// The edge a self-alignment fraction of `static_self_align` names (0 start, ½ centre, 1 end).
fn edge_of(fraction: f32) -> Option<StaticEdge> {
    match fraction {
        0.0 => Some(StaticEdge::Start),
        0.5 => Some(StaticEdge::Center),
        1.0 => Some(StaticEdge::End),
        _ => None,
    }
}

/// The source of a block-strut probe (`spot_probe(_, true)`): the strut is the parent's content
/// box along the inline axis and zero-thick across it, so its border box is the
/// static-position rectangle of a block-level box (CSS 2.1 §10.3.7, §10.6.4; Blink
/// `block_layout_algorithm.cc` gives the candidate the same inline-size area).
/// A point probe in a line (`spot_probe(_, false)`) is zero-wide at the static point and stands
/// at the line's top: the inline-level box hangs from it by its start edge, or by its end edge
/// where the containing block's `direction: rtl` gives `right` the static position of a box
/// with only `top`/`bottom` set (CSS 2.1 §10.3.7; Blink `absolute_utils.cc`
/// GetStaticPositionInsetBias).
///
/// In a text paragraph the probe is not a node of the containing block's tree: the paragraph
/// leaf publishes the static-position rectangle its lines give (`LineGeometry::Paragraph`,
/// `normal_static`) — zero-wide at the static point across the line box, or, for a block-level
/// box (`next_line`), the containing block's inline extent at the line edge the hypothetical
/// box starts at (CSS 2.1 §10.6.4; Blink `InlineLayoutAlgorithm::PlaceOutOfFlowObjects`).
/// `None` for a block-level box in a row of atoms: its rectangle starts the next line, which
/// the probe does not span.
pub(crate) fn static_source(now: &Spot, window: &Window) -> Option<StaticSource> {
    let start = StaticAxis::point(0.0, StaticEdge::Start);
    let end = StaticAxis::point(0.0, StaticEdge::End);
    if let Some(LineGeometry::Paragraph { node, key }) = now.line_source {
        let source = node.id_in(window)?;
        let x = if now.next_line.is_some() {
            if now.self_align.is_some() {
                return None;
            }
            // The hypothetical block box spans the line: `right` takes its end in rtl.
            if now.rtl { StaticAxis::point(1.0, StaticEdge::End) } else { start }
        } else if now.rtl && now.fixed_axes == (false, true) {
            end
        } else {
            start
        };
        return Some(StaticSource { source, measured: Some(key), x, y: start });
    }
    if now.next_line.is_some() {
        return None;
    }
    let source = now.normal_node?.id_in(window)?;
    if !now.block_strut {
        let x = if now.vertical {
            if now.vertical_rl { end } else { start }
        } else if now.rtl && now.fixed_axes == (false, true) {
            end
        } else {
            start
        };
        return Some(StaticSource { source, measured: None, x, y: start });
    }
    let (x, y) = if let Some((kx, ky)) = now.self_align {
        // css-align-3 §justify-abspos/§align-abspos: aligned in the rectangle; the side for
        // `direction`/writing mode is already in the fractions (`static_self_align`).
        let whole = |k: f32| {
            edge_of(k).map(|edge| StaticAxis {
                at: 0.0,
                whole: true,
                edge,
                safe: None,
            })
        };
        (whole(kx)?, whole(ky)?)
    } else if now.vertical {
        // The block flow runs along x: vertical-rl starts at the right edge and the box hangs
        // from it leftwards (css-writing-modes-4 §block-flow); `direction: rtl` turns the
        // vertical inline axis bottom-to-top, the box hangs from the strut's bottom end by its
        // inline-start edge (Blink `absolute_utils.cc` GetStaticPositionInsetBias, kEnd).
        let x = if now.vertical_rl {
            StaticAxis::point(0.0, StaticEdge::End)
        } else {
            start
        };
        let y = if now.rtl {
            StaticAxis::point(1.0, StaticEdge::End)
        } else {
            start
        };
        (x, y)
    } else if now.rtl {
        // CSS 2.1 §10.3.7: in an rtl containing block `right` takes the static position, the
        // box stands on it by its right edge; `text-align` moves the point along the line.
        (
            StaticAxis::point(now.line_align.unwrap_or(1.0), StaticEdge::End),
            start,
        )
    } else {
        (
            StaticAxis::point(now.line_align.unwrap_or(0.0), StaticEdge::Start),
            start,
        )
    };
    Some(StaticSource { source, measured: None, x, y })
}

/// Did layout place the box at its source? Prepaint geometry outside layout coordinates — a
/// rotated text frame (`VerticalPaint`) or a fragment copy (`static_coordinates`) — still
/// needs the hole the probe mapped there.
pub(crate) fn placed_in_layout(now: &Spot, layout_id: gpui::LayoutId, window: &Window) -> bool {
    !now.rotated && !now.fragmented && window.layout_static_source_applied(layout_id)
}
