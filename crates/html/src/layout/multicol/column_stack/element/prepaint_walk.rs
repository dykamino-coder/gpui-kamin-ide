//! Descendant prepaint visits on the shared heap continuation stack.

use super::*;
use gpui::{PrepaintContext, PrepaintStack};

impl ColumnStack {
    pub(super) async fn prepaint_columns_async(
        &mut self,
        stack: &mut PrepaintStack,
        bounds: Bounds<Pixels>,
        context: PrepaintContext<'_>,
    ) {
        let w = f32::from(bounds.size.width);
        let col_w = ((w - self.gap * (self.count as f32 - 1.)) / self.count as f32).max(1.);
        let engine = context.with(|window, cx| self.prepare_columns(col_w, window, cx));
        let _layout = engine
            .as_ref()
            .map(|engine| context.retained_layout(engine));
        let planned = context.with(|window, cx| {
            if engine.is_some() {
                self.column_breaks(col_w, window, cx);
            }
            self.plan_columns(bounds, col_w)
        });
        let step = col_w + self.gap;
        self.record_places(bounds, &planned.0, step);
        for f in &planned.0 {
            let prepared = self
                .prepare_prepaint_frag(stack, f, &planned.0, (bounds, col_w, step), context.clone())
                .await;
            let Some(prepared) = prepared else {
                continue;
            };
            let kid = &mut self.children[f.kid];
            let Some(el) =
                crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)
            else {
                continue;
            };
            let segment = gpui::PaintSegmentId(f.col as u64);
            let routes = prepared
                .replay
                .as_ref()
                .map(|routes| routes.enter_prepaint(&context))
                .transpose();
            if let Ok(_routes) = routes {
                let _coordinates = crate::layout::fragment::static_coordinates::enter(
                    &self.paint,
                    prepared.mapping.clone(),
                );
                let _hits = context.with(|window, _| {
                    crate::hooks::enter_copy_hits(segment, &self.oof.slot_scopes, window)
                });
                let _offset = context.absolute_offset(point(px(0.), px(0.)));
                el.prepaint_async(stack, context.clone()).await;
            }
            kid.laid_w.set(kid.laid_w.get().max(prepared.width));
        }
        let (mut plan, spans) = *planned;
        if self
            .prepaint_native_async(stack, bounds, &plan, context.clone())
            .await
            .is_err()
        {
            plan.failure = Some(crate::layout::fragment::token::Error::InvalidGeometry);
            plan.incomplete();
        }
        for &(kid, sy) in &spans {
            let kid = &mut self.children[kid];
            context.with(|window, cx| {
                kid.el.layout_as_root_at(
                    point(bounds.origin.x, bounds.origin.y + px(sy)),
                    gpui::size(
                        gpui::AvailableSpace::Definite(bounds.size.width),
                        gpui::AvailableSpace::Definite(px(kid.h)),
                    ),
                    window,
                    cx,
                );
            });
            let _offset = context.absolute_offset(point(px(0.), px(0.)));
            kid.el.prepaint_async(stack, context.clone()).await;
        }
        self.collect_gap_geometry(bounds, col_w, &plan, &spans);
        *self.plan.borrow_mut() = plan;
        *self.spans_plan.borrow_mut() = spans;
    }
}
