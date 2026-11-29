//! KaminIDE patch: a subtree whose layout overflow lies far from the window
//! is neither prepainted nor painted (Blink `BoxFragmentPainter` paints only
//! fragments whose ink overflow meets the cull rect; Gecko builds display
//! items only for frames in the dirty rect).
//!
//! What a subtree reaches comes from layout, not from the prepaint of its
//! descendants: the node's border box with the scrollable overflow it shows
//! (`TaffyLayoutEngine::overflow_extent`), placed at the node's window
//! position. Ink beyond those boxes (shadows, outlines, glyph overhang) is
//! covered by the distance: a subtree is skipped only when it lies farther
//! than the larger viewport side from the content mask, the distance the
//! band and paragraph culls of the HTML engine use. Under a scroll node the
//! mask is its interest rect: a scroll that would show a skipped subtree
//! leaves that rect, and the host builds again. Outside the root paint
//! environment (transforms, opacity, groups, exact offsets) the mask is not
//! in window space, and nothing is skipped.

use super::*;

impl Window {
    /// The window rect of the subtree of layout node `id`, whose border box
    /// prepaint places at `bounds`, when it lies far from the content mask
    /// (see the module); `None` when the subtree must be drawn.
    pub fn far_subtree(&mut self, id: LayoutId, bounds: Bounds<Pixels>) -> Option<Bounds<Pixels>> {
        if !self.retained_root_environment() {
            return None;
        }
        let scale = self.scale_factor();
        let extent = self.layout_engine.as_ref()?.overflow_extent(id, scale);
        // The unrounded origin when prepaint kept the layout position (a
        // node moved by `prepaint_at` has only its prepaint one).
        let exact = self.layout_origin_unrounded(id);
        let half = px(0.5 / scale.max(0.01) + 1e-4);
        let origin = if (exact.x - bounds.origin.x).abs() <= half && (exact.y - bounds.origin.y).abs() <= half {
            exact
        } else {
            bounds.origin
        };
        let rect = Bounds { origin: origin + extent.origin, size: extent.size };
        let mask = self.content_mask().bounds;
        let viewport = self.viewport_size();
        let far = viewport.width.max(viewport.height) + px(1.);
        let keep = Bounds {
            origin: point(mask.origin.x - far, mask.origin.y - far),
            size: size(mask.size.width + far * 2., mask.size.height + far * 2.),
        };
        (!rect.intersects(&keep)).then_some(rect)
    }

    /// The line fit and box width of each paragraph under layout node `id`
    /// from its last layout, while `f` asks for more
    /// (`TaffyLayoutEngine::subtree_line_fits`).
    pub fn subtree_line_fits(&self, id: LayoutId, mut f: impl FnMut(Pixels, crate::LineFit) -> bool) {
        let scale = self.scale_factor();
        if let Some(engine) = self.layout_engine.as_ref() {
            engine.subtree_line_fits(id, scale, &mut f);
        }
    }
}
