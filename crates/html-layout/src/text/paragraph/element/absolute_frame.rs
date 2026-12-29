//! Fragment geometry and the hypothetical position of an absolute inline child.

use crate::text::inline::OverlayAt;
use crate::text::paragraph::{Paragraph, justify::Seg};
use gpui::{Bounds, Pixels, Point, px};

impl Paragraph {
    /// Layout always uses the fragment size. Translate the frame on an
    /// automatic axis so that its start edge is the hypothetical position.
    pub(super) fn absolute_frame(
        &self,
        segs: &[Seg],
        at: usize,
        how: &OverlayAt,
        bounds: Bounds<Pixels>,
        insertion: Point<Pixels>,
        next_line: bool,
    ) -> Option<(Bounds<Pixels>, bool)> {
        let cb = how.cb?;
        let (x_set, y_set) = how.inline_insets?;
        let start = at.saturating_add_signed(cb.start);
        let end = at.saturating_add_signed(cb.end);
        let mut frame = self.inline_cb_rect(segs, start, end, cb.pad, bounds)?;
        let mut hang_right = false;
        if !x_set {
            frame.origin.x = insertion.x;
            if self.wrap.rtl {
                // A zero-length fragment uses the same visual runs and line
                // alignment as its containing block, including mixed text.
                let x = if next_line {
                    bounds.origin.x + bounds.size.width
                } else {
                    self.inline_cb_rect(segs, at, at, [0.; 4], bounds)?.origin.x
                };
                hang_right = next_line || self.rtl_level_at(at);
                frame.origin.x = if hang_right { x - frame.size.width } else { x };
            }
        }
        if !y_set {
            frame.origin.y = insertion.y;
        }
        frame.origin.x += px(cb.shift.0);
        frame.origin.y += px(cb.shift.1);
        Some((frame, hang_right))
    }
}
