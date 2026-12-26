//! Замеры поддерева атома, общие для кадров (`AtomMemo`).

use crate::tolerance::COORD_EPS;
use gpui::{App, Window, size};
use std::cell::Cell;

/// What the atom's subtree alone decides, kept on its layout root while the frame
/// tree keeps the subtree (`gpui::Window::set_layout_memo`): it is not measured again.
pub(super) struct AtomMemo {
    /// Margin-box min-content and max-content widths.
    pub(super) min: f32,
    pub(super) max: f32,
    /// Max-content height and baseline; `None` if the width never changes.
    pub(super) snap: Option<(f32, Option<f32>)>,
    /// Copy measured at a width, the most recent `AT_WIDTH_KEPT` widths.
    pub(super) at_width: Cell<Vec<AtWidth>>,
}

/// The copy of an atom measured at one width.
#[derive(Clone, Copy)]
pub(super) struct AtWidth {
    /// The width asked: the shrink-to-fit width of the atom, or the width of
    /// the containing block its percentages refer to.
    pub(super) space: f32,
    /// Margin-box size and baseline.
    pub(super) width: f32,
    pub(super) height: f32,
    pub(super) base: Option<f32>,
}

/// Widths kept per atom: a live resize asks a new width in every frame, so an
/// unbounded list would grow with every width the window passed through.
const AT_WIDTH_KEPT: usize = 8;

impl AtomMemo {
    /// Add a measurement to `seen`, dropping the oldest beyond `AT_WIDTH_KEPT`.
    pub(super) fn remember(seen: &mut Vec<AtWidth>, m: AtWidth) {
        if seen.len() >= AT_WIDTH_KEPT {
            seen.remove(0);
        }
        seen.push(m);
    }

    /// Measure the copy `snap` of an atom wrapper laid out at max-content.
    /// `share`: the width also depends on the containing block by a percentage.
    pub(super) fn measure(
        snap: &mut gpui::LayoutMeasurement,
        max: f32,
        share: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> Self {
        let content = |w| size(w, gpui::AvailableSpace::MaxContent);
        let (smin, _, _) = snap.measure(content(gpui::AvailableSpace::MinContent), window, cx);
        let min = f32::from(smin.width);
        let snap = (share || min < max - COORD_EPS).then(|| {
            let (smax, sbase, _) =
                snap.measure(content(gpui::AvailableSpace::MaxContent), window, cx);
            (f32::from(smax.height), sbase.map(f32::from))
        });
        Self {
            min,
            max,
            snap,
            at_width: Cell::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widths_seen_during_a_resize_stay_bounded() {
        let mut seen = Vec::new();
        for w in 0..100 {
            let at = AtWidth {
                space: w as f32,
                width: 1.0,
                height: 1.0,
                base: None,
            };
            AtomMemo::remember(&mut seen, at);
        }
        assert_eq!(seen.len(), AT_WIDTH_KEPT);
        assert_eq!(
            seen.first().map(|m| m.space),
            Some((100 - AT_WIDTH_KEPT) as f32)
        );
        assert_eq!(seen.last().map(|m| m.space), Some(99.0));
    }
}
