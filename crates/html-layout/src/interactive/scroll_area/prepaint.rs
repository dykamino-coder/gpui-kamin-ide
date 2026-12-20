//! Scrollport and scrollbar geometry share one box for input and paint.

use super::*;
use gpui::{Bounds, Element, LayoutId, Pixels, Window};

impl ScrollArea {
    pub(super) fn paint_bounds(
        &self,
        bounds: Bounds<Pixels>,
        layout: LayoutId,
        window: &mut Window,
    ) -> Bounds<Pixels> {
        // Match CSS border painting: inset the unrounded box, not a rounded
        // border box. A relocated prepaint_at node must retain its new bounds.
        let exact = Bounds {
            origin: window.layout_origin_unrounded(layout),
            size: window.layout_size_unrounded(layout),
        };
        let half = gpui::px(0.5 / window.scale_factor().max(0.01) + 1e-4);
        let near = |a: Pixels, b: Pixels| (a - b).abs() <= half;
        if near(exact.left(), bounds.left())
            && near(exact.top(), bounds.top())
            && near(exact.right(), bounds.right())
            && near(exact.bottom(), bounds.bottom())
        {
            exact
        } else {
            bounds
        }
    }

    pub(super) fn prepaint_bars(
        &self,
        child: &<Self as Element>::RequestLayoutState,
        paint_bounds: Bounds<Pixels>,
        window: &mut Window,
    ) -> Vec<crate::interactive::scrollbars::interaction::HitBar> {
        // DevTools `why` geometry: the scroller by node, its scrollport and offset.
        crate::why::geometry(|| {
            let point = |p: gpui::Point<Pixels>| [f32::from(p.x), f32::from(p.y)];
            let rect = |b: Bounds<Pixels>| {
                let [x, y] = point(b.origin);
                [x, y, f32::from(b.size.width), f32::from(b.size.height)]
            };
            crate::why::Row {
                node: self.tree.as_deref().map_or(0, |t| t.node_id),
                kind: if self.root.is_some() {
                    "root_scroll"
                } else {
                    "scroll"
                },
                phase: "prepaint",
                bounds: rect(paint_bounds),
                // The area the handle scrolls, not the border box with its bars.
                scrollport: Some(rect(child.1.bounds())),
                offset: Some(point(child.1.offset()).map(|v| -v + 0.0)),
                max_offset: Some(point(child.1.max_offset())),
                ..Default::default()
            }
        });
        let bars = RootBars {
            style: self.style.clone(),
            freeze: self.freeze_scrollbars,
            handle: child.1.clone(),
            extent: child.2.clone(),
            interaction: child.4.clone(),
            bounds: paint_bounds,
            animation: child.5.clone(),
        };
        // The root scrollport's bars follow the offset: the document's frame
        // element draws them after its record each frame (`RootBars`).
        match self.root.as_ref().filter(|root| root.hosted.get()) {
            Some(root) => {
                root.bars.replace(Some(Rc::new(bars)));
                Vec::new()
            }
            None => bars.prepaint(window),
        }
    }
}
