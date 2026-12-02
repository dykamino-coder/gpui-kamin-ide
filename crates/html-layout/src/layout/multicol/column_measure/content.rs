//! The answer of a column stack's measure: its size, its baselines and the
//! scrollable overflow of its column fragments.

use crate::layout::multicol::spanner::RowExtent;
use gpui::{Bounds, MeasuredContent, Pixels, Size, point, px, size};

/// A horizontal stack `width` wide: its columns run along x, its lines and
/// pieces along y.
pub(super) fn horizontal(
    width: f32,
    (height, first, last, (inline, block)): RowExtent,
) -> MeasuredContent {
    content(size(px(width), px(height)), first, last, (inline, block))
}

/// A vertical stack `inline` tall: its columns run along y, its block
/// extent is its width.
pub(super) fn vertical(inline: f32, (block, _, _, (along, across)): RowExtent) -> MeasuredContent {
    content(size(px(block), px(inline)), None, None, (across, along))
}

/// The measured stack of `measured` with its baselines and its scrollable
/// overflow: the physical extent `(width, height)` its fragments reach from
/// its origin (css-multicol-1 §8.2: the overflow columns overflow the
/// multi-column container in the inline direction, so a scroller around it
/// reaches them; a monolithic piece taller than its column overflows it in
/// the block direction).
fn content(
    measured: Size<Pixels>,
    first_y: Option<Pixels>,
    last_y: Option<Pixels>,
    (width, height): (f32, f32),
) -> MeasuredContent {
    let reach = size(px(width), px(height));
    let overflow = (reach.width > measured.width || reach.height > measured.height).then(|| {
        Bounds::new(
            point(px(0.0), px(0.0)),
            size(
                reach.width.max(measured.width),
                reach.height.max(measured.height),
            ),
        )
    });
    MeasuredContent {
        first_y,
        last_y,
        overflow,
        ..MeasuredContent::new(measured)
    }
}
