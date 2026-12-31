//! Paint outside the clips of the tree.

use crate::hooks::Wrap;
use gpui::{AnyElement, App, Bounds, ContentMask, Pixels, Window, point, px};

/// A box laid out against the window where it stands in the tree
/// (`stacking::window_box`): the clips of its ancestors are no clips of its
/// containing block (CSS 2.1 §11.1.1).
pub struct Unclipped {
    pub child: AnyElement,
}

fn window_mask(window: &Window) -> ContentMask<Pixels> {
    ContentMask {
        bounds: Bounds::new(point(px(0.0), px(0.0)), window.viewport_size()),
    }
}

impl Wrap for Unclipped {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let mask = window_mask(window);
        window.with_content_mask_exact(mask, |window| self.child.prepaint(window, cx));
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let mask = window_mask(window);
        window.with_content_mask_exact(mask, |window| self.child.paint(window, cx));
    }
}
