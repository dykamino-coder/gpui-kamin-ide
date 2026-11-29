//! Table repeat bands and fragment tails finish before the copied flow paints.

use crate::layout::fragment::{fragment_mask, types::Frag};
use crate::layout::multicol::column_stack::ColumnStack;
use crate::tolerance::COORD_EPS;
use gpui::{App, Bounds, Pixels, Point, Window, point, px, size};

impl ColumnStack {
    /// Repeat bands use their own clips. A table tail fills only the laid width,
    /// snapped to device pixels, without covering a neighboring column.
    #[inline(never)]
    pub(super) fn paint_fragment_decorations(
        &mut self,
        f: &Frag,
        plan_all: &[Frag],
        (at, col_w, spill): (Point<Pixels>, f32, Pixels),
        window: &mut Window,
        cx: &mut App,
    ) {
        let (x, y) = (at.x, at.y);
        let wraps = self.wraps();
        let kid = &mut self.children[f.kid];
        if let Some(r) = kid.repeat.as_mut() {
            let mask_scale = window.scale_factor();
            let band_mask = |top: f32, h: f32| {
                fragment_mask::snap(
                    Bounds {
                        origin: point(x - spill, y + px(top)),
                        size: size(px(col_w) + spill + spill, px(h)),
                    },
                    mask_scale,
                )
            };
            r.paint_bands(f, |el, top, h| {
                window.with_content_mask(Some(band_mask(top, h)), |window| el.paint(window, cx));
            });
        }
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
            let foot_top = kid.repeat.as_ref().and_then(|r| r.foot_top(f));
            let (tail_top, tail) = match foot_top {
                Some(top) if top <= f.h + COORD_EPS => (f.h + band, f.foot - band),
                Some(_) => (f.h, f.foot - band),
                None => (f.h, line_h - f.y - f.h),
            };
            let w = kid.laid_w.get().min(col_w);
            if tail > COORD_EPS && w > COORD_EPS {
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
    }
}
