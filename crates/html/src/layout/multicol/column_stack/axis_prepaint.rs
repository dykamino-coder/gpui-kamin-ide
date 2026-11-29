//! Vertical column placement with heap-backed descendant visits.
use super::ColumnStack;
use crate::layout::fragment::types::{StackAxis, axis_box};
use gpui::{Bounds, IntoElement, Pixels, PrepaintContext, PrepaintStack, point, px, size};

impl ColumnStack {
    pub(crate) async fn prepaint_axis_async(
        &mut self,
        stack: &mut PrepaintStack,
        bounds: Bounds<Pixels>,
        context: PrepaintContext<'_>,
    ) {
        let axis = self.axis;
        let (inline_avail, block_avail) = self.axis_sizes(bounds);
        let (col_w, mut plan, spans) = context.with(|window, cx| {
            let col_w = ((inline_avail - self.gap * (self.count as f32 - 1.0)) / self.count as f32)
                .max(1.0);
            if let Some(recipe) = self.deferred.clone() {
                recipe.prepare(self, col_w, window, cx);
            }
            self.col_w.set(col_w);
            let heights = self.kid_geoms();
            let (_, lines, mut plan, spans) = self.balance(&heights);
            plan.check_copies(|kid| self.children[kid].frags.len() + 1);
            *self.lines_plan.borrow_mut() = lines;
            self.plan_oof(&plan, bounds);
            (col_w, plan, spans)
        });
        if self
            .prepaint_native_async(stack, bounds, &plan, context.clone())
            .await
            .is_err()
        {
            plan.failure = Some(crate::layout::fragment::token::Error::InvalidGeometry);
            plan.incomplete();
        }
        let step = col_w + self.gap;
        let rl = axis == StackAxis::VerticalRl;
        for f in &plan {
            let full_h = self.children[f.kid].h;
            let (c, ry) = self.place(f.col);
            let rel = self.children[f.kid].rel;
            // Lay out the complete block, then admit its slice (css-break-3 section 4).
            let b = axis_box(
                axis,
                bounds.origin,
                block_avail,
                c as f32 * step,
                col_w,
                ry + f.y - f.from,
                full_h,
            );
            let kid = &mut self.children[f.kid];
            let prepared = context.with(|window, cx| {
                let measured = kid.measure.is_some()
                    || matches!(
                        kid.breaks_w,
                        Some(crate::layout::fragment::types::BreaksAt::Width(_))
                    );
                let Some(el) =
                    crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)
                else {
                    return false;
                };
                // The auto inline size fills the column (CSS 2.1 section 10.3.3 in logical
                // axes). A vertical copy needs a stretching row wrapper; vertical-rl
                // starts at its right edge. Measured copies already have that wrapper.
                if !measured {
                    use gpui::{ParentElement as _, Styled as _};
                    let inner = std::mem::replace(el, gpui::Empty.into_any_element());
                    let w = gpui::div().flex().w(b.size.width).h(b.size.height);
                    let w = if rl {
                        w.flex_row_reverse()
                    } else {
                        w.flex_row()
                    };
                    *el = w.child(inner).into_any_element();
                }
                // Place the root at its absolute origin so layout edges and the fragment
                // mask round in the same device grid, including fractional columns.
                el.layout_as_root_at(
                    point(b.origin.x + px(rel.0), b.origin.y + px(rel.1)),
                    size(
                        gpui::AvailableSpace::Definite(b.size.width),
                        gpui::AvailableSpace::Definite(b.size.height),
                    ),
                    window,
                    cx,
                );
                true
            });
            if !prepared {
                continue;
            }
            let el = crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)
                .unwrap();
            let _offset = context.absolute_offset(point(px(0.), px(0.)));
            el.prepaint_async(stack, context.clone()).await;
        }
        // A spanner fills the inline side of the containing box.
        for &(kid, sy) in &spans {
            let h = self.children[kid].h;
            let b = axis_box(axis, bounds.origin, block_avail, 0.0, inline_avail, sy, h);
            let kid = &mut self.children[kid];
            context.with(|window, cx| {
                kid.el.layout_as_root_at(
                    b.origin,
                    size(
                        gpui::AvailableSpace::Definite(b.size.width),
                        gpui::AvailableSpace::Definite(b.size.height),
                    ),
                    window,
                    cx,
                )
            });
            let _offset = context.absolute_offset(point(px(0.), px(0.)));
            kid.el.prepaint_async(stack, context.clone()).await;
        }
        self.collect_gap_geometry(bounds, col_w, &plan, &spans);
        *self.plan.borrow_mut() = plan;
        *self.spans_plan.borrow_mut() = spans;
    }
}
