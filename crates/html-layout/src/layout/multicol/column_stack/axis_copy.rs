//! The slice of a piece in a column of a vertical stack.

use super::ColumnStack;
use super::element::copy_paint::{CopyPaint, Slice};
use crate::layout::fragment::types::{Frag, axis_box};
use crate::tolerance::COORD_EPS;
use gpui::{Bounds, Pixels, Window, point, px};

impl ColumnStack {
    /// How the copy of `f` is painted; `plan` is that of the whole stack.
    pub(super) fn axis_copy(
        &self,
        f: &Frag,
        plan: &[Frag],
        bounds: Bounds<Pixels>,
        window: &Window,
    ) -> CopyPaint {
        let split = plan.iter().filter(|g| g.kid == f.kid).nth(1).is_some();
        let slice = split.then(|| Slice {
            clip: self.axis_clip(f, plan, bounds, window, false),
            nested: self.axis_clip(f, plan, bounds, window, true),
            fragment: None,
        });
        self.copy_paint(f, slice)
    }

    fn axis_clip(
        &self,
        f: &Frag,
        plan: &[Frag],
        bounds: Bounds<Pixels>,
        window: &Window,
        nested: bool,
    ) -> Bounds<Pixels> {
        let (_, block_avail) = self.axis_sizes(bounds);
        let col_w = self.col_w.get();
        let (c, ry) = self.place(f.col);
        let kid = &self.children[f.kid];
        // The cut runs across the BLOCK axis; along the inline axis a column
        // does not clip (css-multicol-1 §8.1 "visibly overflows and is not
        // clipped to the column box"): the overhang is a window's height, as
        // the horizontal stack's is its width. Except in a nested multicol
        // container (`nested_cols`).
        let spill = if kid.nested_cols {
            0.0
        } else {
            f32::from(window.viewport_size().height).max(f32::from(bounds.size.height))
        };
        // Ink overflow above the first and below the last fragment is
        // visible, as in the horizontal stack (`copy_slice`).
        let continued = plan
            .iter()
            .any(|g| g.kid == f.kid && g.copy == f.copy + 1);
        let line_h = self.lines_plan.borrow().first().map_or(0.0, |l| l.1);
        // Measuring a size does not clip the ink overflow of edges without a
        // break (css-break-3 §5.4). A nested stack sets a clip of its own.
        let keep = spill == 0.0 || nested;
        let up = if !keep && f.copy == 0 && f.from <= COORD_EPS {
            spill
        } else {
            0.0
        };
        let down = if keep || continued || f.from + f.h < kid.over - COORD_EPS {
            0.0
        } else {
            (line_h - f.y - f.h).max(0.0)
        };
        let b = axis_box(
            self.axis,
            bounds.origin,
            block_avail,
            c as f32 * (col_w + self.gap) - spill,
            col_w + spill + spill,
            ry + f.y - up,
            f.h + up + down,
        );
        Bounds {
            origin: point(b.origin.x + px(kid.rel.0), b.origin.y + px(kid.rel.1)),
            size: b.size,
        }
    }
}
