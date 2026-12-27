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
        // Срез поперёк БЛОЧНОЙ оси; вдоль строчной колонка переполнение
        // не режет (css-multicol-1 §8.1 «visibly overflows and is not
        // clipped to the column box») — вылет на высоту окна, как у
        // горизонтальной стопки на его ширину. Кроме вложенного
        // многоколоночника (`nested_cols`).
        let spill = if kid.nested_cols {
            0.0
        } else {
            f32::from(window.viewport_size().height).max(f32::from(bounds.size.height))
        };
        // Чернильное переполнение над первым и под последним фрагментом
        // видно — как у горизонтальной стопки (`copy_slice`).
        let continued = plan
            .iter()
            .any(|g| g.kid == f.kid && g.copy == f.copy + 1);
        let line_h = self.lines_plan.borrow().first().map_or(0.0, |l| l.1);
        // Измерение размера не обрезает чернильное переполнение краёв
        // без разрыва (css-break-3 §5.4). Свой clip задаёт вложенная стопка.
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
