//! Жизненный цикл GPUI-элемента; отделён от состояния и конструкторов.

use super::painting::paint_body;
use crate::hooks::Hooks;

use super::Grouped;
use crate::paint::effects::{mask_geometry, rectangular_clip};
use gpui::{App, Bounds, LayoutId, Pixels, Window};

impl Hooks for Grouped {
    type Layout = LayoutId;
    type Prepaint = (Bounds<Pixels>, Bounds<Pixels>);

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, Self::Layout) {
        let layout_id = self.child.request_layout(window, cx);
        (layout_id, layout_id)
    }

    fn prepaint(
        &mut self,
        bounds: Bounds<Pixels>,
        state: &mut LayoutId,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint {
        let context = gpui::PrepaintContext::new(window, cx);
        reblessive::Stack::new()
            .enter(|stack| self.prepaint_async(stack, bounds, state, context))
            .finish()
    }

    fn prepaint_async<'a, 'env: 'a>(
        &'a mut self,
        stack: &'a mut gpui::PrepaintStack,
        bounds: Bounds<Pixels>,
        state: &'a mut LayoutId,
        context: gpui::PrepaintContext<'env>,
    ) -> gpui::PrepaintFuture<'a, Self::Prepaint> {
        Box::pin(async move {
            // The reference box precedes a pure translation placed by the child.
            let clip_bounds = context
                .with(|window, _| rectangular_clip::reference_box(self, bounds, *state, window));
            self.child.prepaint_async(stack, context.clone()).await;
            let mask_box = context.with(|window, cx| {
                let mask_box = mask_geometry::positioning_box(
                    self.mask.as_ref().and_then(|m| m.geometry()),
                    bounds,
                    *state,
                    window,
                );
                if let Some(clip) = self.corner_clip.as_mut() {
                    clip.prepaint(mask_box, window, cx);
                }
                mask_box
            });
            (clip_bounds, mask_box)
        })
    }

    fn paint(
        &mut self,
        bounds: Bounds<Pixels>,
        _state: &mut Self::Layout,
        _prepaint: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        paint_body(self, bounds, _state, _prepaint, window, cx)
    }
}
