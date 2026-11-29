//! `impl Element` для `ColumnStack`: запрос раскладки, `prepaint` (укладка по реальной
//! ширине, расстановка кусков по колонкам, спаннеры во всю ширину, границы для линеек
//! промежутков) и `paint` (маски только у разрезанных детей, позиционированные
//! фрагменты вторым проходом по CSS 2.1 Appendix E). Вертикальная ось уходит в `axis`.

use crate::hooks::Hooks;
use crate::layout::fragment::types::Frag;
use crate::layout::multicol::column_stack::ColumnStack;
use gpui::{App, Bounds, LayoutId, Pixels, Window, point, px};
mod copies;
#[cfg(test)]
mod depth_tests;
mod native;
mod paint;
mod paint_decorations;
mod piece;
mod prepaint;
mod prepaint_piece;
mod prepaint_walk;
mod replay;

impl ColumnStack {
    /// Install the prepared measure before recursive prepaint, so its payload
    /// and construction temporaries do not occupy every ancestor frame.
    #[inline(never)]
    fn prepare_columns(
        &mut self,
        col_w: f32,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<gpui::RetainedLayout> {
        let measured = self.deferred.as_ref().and_then(|r| r.take_measured(col_w));
        match measured {
            Some(measured) => {
                crate::work::add!(MulticolMeasureReuses, 1);
                let engine = measured.install(self);
                self.measured_layout = Some(engine.clone());
                Some(engine)
            }
            None => {
                self.measured_layout = None;
                self.measure_columns(col_w, window, cx);
                None
            }
        }
    }

    /// Меры детей по реальной ширине колонки (отложенная стопка и точки разрыва).
    #[inline(never)]
    fn measure_columns(&mut self, col_w: f32, window: &mut Window, cx: &mut App) {
        if let Some(recipe) = self.deferred.clone() {
            recipe.prepare(self, col_w, window, cx);
        }
        self.column_breaks(col_w, window, cx);
    }
}

impl Hooks for ColumnStack {
    type Layout = LayoutId;
    type Prepaint = Bounds<Pixels>;

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, Self::Layout) {
        self.request_column_layout(window, cx)
    }

    fn prepaint(
        &mut self,
        _bounds: Bounds<Pixels>,
        state: &mut Self::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint {
        let context = gpui::PrepaintContext::new(window, cx);
        reblessive::Stack::new()
            .enter(|stack| self.prepaint_async(stack, _bounds, state, context))
            .finish()
    }

    fn prepaint_async<'a, 'env: 'a>(
        &'a mut self,
        stack: &'a mut gpui::PrepaintStack,
        _: Bounds<Pixels>,
        state: &'a mut Self::Layout,
        context: gpui::PrepaintContext<'env>,
    ) -> gpui::PrepaintFuture<'a, Self::Prepaint> {
        Box::pin(async move {
            let bounds = context.with(|window, _| Bounds {
                origin: window.layout_origin_unrounded(*state),
                size: window.layout_size_unrounded(*state),
            });
            if self.axis.is_vertical() {
                self.prepaint_axis_async(stack, bounds, context).await;
            } else {
                self.prepaint_columns_async(stack, bounds, context).await;
            }
            bounds
        })
    }

    fn paint(
        &mut self,
        _bounds: Bounds<Pixels>,
        _state: &mut Self::Layout,
        prepaint: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        let bounds = *prepaint;
        if self.axis.is_vertical() {
            self.paint_axis(bounds, window, cx);
            return;
        }
        match self.measured_layout.clone() {
            Some(mut engine) => window
                .with_retained_layout(&mut engine, |window| self.paint_columns(bounds, window, cx)),
            None => self.paint_columns(bounds, window, cx),
        }
    }
}

impl ColumnStack {
    /// Горизонтальная отрисовка колонок по плану prepaint.
    #[inline(never)]
    fn paint_columns(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        if self.oof.plan.borrow().failure.is_some() || self.record_native(window, cx).is_err() {
            return;
        }
        let (parts, plan_all, plan) = self.prepare_paint_plan();
        let col_w = self.col_w.get();
        let step = col_w + self.gap;
        self.paint_frags(window, cx, bounds, col_w, step, parts, plan_all, plan);
        let spans = self.spans_plan.borrow().clone();
        for (kid, _) in spans {
            self.children[kid].el.paint(window, cx);
        }
        // Positioned continuations without a column copy of their ancestors.
        let _ = self.paint_orphans(window);
    }

    /// Finish plan cloning and CSS 2.1 Appendix E ordering before recursive paint.
    #[inline(never)]
    fn prepare_paint_plan(&self) -> (Vec<usize>, Vec<Frag>, Vec<Frag>) {
        let plan = self.plan.borrow().clone();
        let mut parts = vec![0usize; self.children.len()];
        for f in &plan {
            parts[f.kid] += 1;
        }
        let plan_all = plan.fragments.clone();
        let plan: Vec<Frag> = plan
            .iter()
            .filter(|f| !self.children[f.kid].positioned)
            .chain(plan.iter().filter(|f| self.children[f.kid].positioned))
            .copied()
            .collect();
        (parts, plan_all, plan)
    }
}
