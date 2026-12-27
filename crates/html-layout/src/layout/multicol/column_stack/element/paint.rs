//! Краска фрагментов колонок: маски колонок, копии детей, сдвиги.

use crate::layout::fragment::types::Frag;
use crate::layout::fragment::fragment_mask;
use crate::layout::multicol::column_stack::ColumnStack;
use crate::tolerance::COORD_EPS;
use gpui::{App, Bounds, Pixels, Window, point, px, size};

impl ColumnStack {
    // Fragment painting shares the column geometry and the active GPUI context.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_frags(
        &mut self,
        window: &mut Window,
        cx: &mut App,
        bounds: Bounds<Pixels>,
        (col_w, step): (f32, f32),
        plan_all: Vec<Frag>,
        plan: Vec<Frag>,
    ) {
        let mut replayed = std::collections::HashMap::new();
        for f in plan {
            let (c, ry) = self.place(f.col);
            // Срез едет вместе со сдвинутым фрагментом (css-break-3 §5.5):
            // маска, оставленная на месте колонки, съедала его целиком
            // (`out-of-flow-in-multicolumn-042/045`, проба `pm3`).
            let rel = self.children[f.kid].rel;
            let x = bounds.origin.x + px(c as f32 * step + rel.0);
            let x = x + px(self.children[f.kid].par.dx);
            let y = bounds.origin.y + px(ry + f.y + rel.1);
            // The repeated bands of a table, each under a mask of its own band.
            if let Some(mut r) = self.children[f.kid].repeat.take() {
                r.paint_bands(&f, |el, top, h| {
                    let band = self.band_paint(point(x, y), (top, h), (bounds, col_w), window);
                    band.paint(&mut |window, cx| el.paint(window, cx), window, cx);
                });
                self.children[f.kid].repeat = Some(r);
            }
            let wraps = self.wraps();
            let kid = &mut self.children[f.kid];
            // Хвост непоследнего фрагмента таблицы — фоном таблицы (`slack`).
            if let Some(bg) = kid.slack
                && plan_all
                    .iter()
                    .any(|g| g.kid == f.kid && g.copy == f.copy + 1)
            {
                let line = if wraps { f.col / self.count } else { 0 };
                let line_h = self.lines_plan.borrow().get(line).map_or(0.0, |l| l.1);
                let band = kid
                    .repeat
                    .as_ref()
                    .and_then(|r| r.foot)
                    .map_or(0.0, |b| b.1);
                // Хвост — остаток фрагментаинера без полосы подвала: под
                // подвалом, если тот стоит сразу под последним рядом
                // (`Repeat::foot_top`), иначе над ним.
                let foot_top = kid.repeat.as_ref().and_then(|r| r.foot_top(&f));
                let (tail_top, tail) = match foot_top {
                    Some(top) if top <= f.h + COORD_EPS => (f.h + band, f.foot - band),
                    Some(_) => (f.h, f.foot - band),
                    None => (f.h, line_h - f.y - f.h),
                };
                // Не шире колонки: разложенная ширина копии несёт дробный
                // остаток раскладки, и хвост залезал на край соседней колонки
                // (`multi-line-row-flex-fragmentation-090`: пиксель красного у
                // левого края третьей колонки).
                let w = kid.laid_w.get().min(col_w);
                if tail > COORD_EPS && w > COORD_EPS {
                    // По пикселям устройства, как маска фрагмента: дробная
                    // ширина копии (`33.333px`) иначе оставляла полупрозрачный
                    // край рядом с соседом (`multi-line-row-flex-
                    // fragmentation-090`).
                    let sf = window.scale_factor();
                    window.paint_quad(gpui::fill(
                        fragment_mask::snap(
                            Bounds {
                                origin: point(x, y + px(tail_top)),
                                size: size(px(w), px(tail)),
                            },
                            sf,
                        )
                        .bounds,
                        bg,
                    ));
                }
            }
            let geometry = (bounds, col_w, step);
            if self.replays(f.kid, &plan_all)
                && self.paint_piece_replayed(&f, &plan_all, geometry, &mut replayed, window, cx)
            {
                continue;
            }
            let slice = self.copy_slice(&f, &plan_all, point(x, y), (bounds, col_w), window);
            let copy = self.copy_paint(&f, slice);
            let kid = &mut self.children[f.kid];
            if let Some(el) =
                crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)
            {
                copy.paint(&mut |window, cx| el.paint(window, cx), window, cx);
            }
        }
        crate::layout::fragment::replay::paint_late(&replayed, window);
    }
}
