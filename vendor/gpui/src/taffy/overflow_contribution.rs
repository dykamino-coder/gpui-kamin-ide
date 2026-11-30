//! KaminIDE patch: native overflow geometry for independently measured children.

use super::{LayoutId, TaffyLayoutEngine};
use crate::{Bounds, Pixels, point, size};

impl TaffyLayoutEngine {
    pub fn overflow_contribution(&self, id: LayoutId, scale: f32) -> Bounds<Pixels> {
        let node = id.into();
        let layout = self.taffy.unrounded_layout(node);
        let style = self.taffy.style(node).expect(super::EXPECT_MESSAGE);
        let rect = taffy::compute_scrollable_overflow_contribution(
            layout.relative_offset,
            layout.size,
            taffy::in_border_box(layout.scrollable_overflow_rect, layout.border),
            style.overflow,
            style.contain,
            false,
        );
        Bounds {
            origin: point(Pixels(rect.left / scale), Pixels(rect.top / scale)),
            size: size(
                Pixels((rect.right - rect.left) / scale),
                Pixels((rect.bottom - rect.top) / scale),
            ),
        }
    }

    /// KaminIDE patch: the node's border box with the scrollable overflow it
    /// shows (CSS Overflow 3 §2.2), from its last layout, unrounded and
    /// relative to its border-box origin: what its subtree reaches.
    pub fn overflow_extent(&self, id: LayoutId, scale: f32) -> Bounds<Pixels> {
        let node = id.into();
        let layout = self.taffy.unrounded_layout(node);
        let style = self.taffy.style(node).expect(super::EXPECT_MESSAGE);
        let rect = taffy::compute_scrollable_overflow_contribution(
            taffy::Point::ZERO,
            layout.size,
            taffy::in_border_box(layout.scrollable_overflow_rect, layout.border),
            style.overflow,
            style.contain,
            false,
        );
        Bounds {
            origin: point(Pixels(rect.left / scale), Pixels(rect.top / scale)),
            size: size(
                Pixels((rect.right - rect.left) / scale),
                Pixels((rect.bottom - rect.top) / scale),
            ),
        }
    }

    /// KaminIDE patch: the scrollable overflow rectangle of node `id` from its
    /// last layout (CSS Overflow 3 §2.2), unrounded, relative to its padding
    /// box origin: what a scroll container scrolls, end padding included.
    pub fn scrollable_overflow(&self, id: LayoutId, scale: f32) -> Bounds<Pixels> {
        let r = self.taffy.unrounded_layout(id.into()).scrollable_overflow_rect;
        Bounds {
            origin: point(Pixels(r.left / scale), Pixels(r.top / scale)),
            size: size(
                Pixels((r.right - r.left) / scale),
                Pixels((r.bottom - r.top) / scale),
            ),
        }
    }

    /// KaminIDE patch: the line fit of each paragraph in the subtree of `id`
    /// with its box width, from the last layout, in tree order, while `f`
    /// asks for more: a subtree not prepainted still tells its lines.
    pub fn subtree_line_fits(
        &self,
        id: LayoutId,
        scale: f32,
        f: &mut dyn FnMut(Pixels, super::LineFit) -> bool,
    ) -> bool {
        use taffy::TraversePartialTree;
        let node = id.into();
        if let Some(fit) = self.taffy.get_node_context(node).and_then(|c| c.measure.borrow().line_fit()) {
            let width = self.taffy.unrounded_layout(node).size.width / scale;
            return f(Pixels(width), fit);
        }
        self.taffy
            .child_ids(node)
            .all(|child| self.subtree_line_fits(LayoutId::from(child), scale, f))
    }
}
