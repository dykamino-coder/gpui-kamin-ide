//! KaminIDE patch: the window's one cull policy, and a subtree whose layout
//! overflow lies outside it is neither prepainted nor painted (Blink
//! `BoxFragmentPainter` paints only fragments whose ink overflow meets the
//! cull rect; Gecko builds display items only for frames in the dirty rect).
//!
//! The cull rect (`Window::cull_rect`) is the content mask in window space
//! grown by the cull distance (`Window::cull_distance`) on every side; every
//! cull of the window (this one, the HTML engine's paragraph lines and band
//! kids) skips only what lies wholly outside it. The distance stands for ink
//! layout does not place (shadows, outlines, glyph overhang beyond the boxes)
//! and keeps one viewport of scroll drawn ahead.
//!
//! What a subtree reaches comes from layout, not from the prepaint of its
//! descendants: the node's border box with the scrollable overflow it shows
//! (`TaffyLayoutEngine::overflow_extent`), placed at the node's window
//! position. Under a transform that rect is tested by its mapped image, as
//! Blink tests a rect under a transform (`CullRect::IntersectsTransformed`):
//! at prepaint a transformed subtree runs in local space under a hit scope
//! (`with_hitbox_transform`), so the rect and the visible part of the local
//! mask are mapped out scope by scope and clipped by each parent's clip; at
//! paint the current transformation maps the rect into window space, where
//! the mask already is (masks are mapped as they are pushed). A
//! group or a captured segment paints in window space against its own mask,
//! so the same test holds. Under a scroll node the mask is its interest rect:
//! a scroll that would show a skipped subtree leaves that rect, and the host
//! builds again. Only a 3D plane has no flat image of the rect (its
//! projection depends on depth): nothing is skipped there.

use super::*;

thread_local! {
    /// Subtrees given a cull owner inside a 3D plane, where none is skipped.
    static PLANE_REFUSALS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// KaminIDE patch: the subtrees given a cull owner that were drawn because
/// they lay in a 3D rendering context since the last call (DevTools work
/// counters tell why far subtrees are drawn).
pub fn take_far_env_refusals() -> u64 {
    PLANE_REFUSALS.with(|n| n.replace(0))
}

/// KaminIDE patch: the cull distance of a window of `viewport` size, the one
/// definition every cull and scroll margin of the window uses.
///
/// One viewport along either axis in every direction: a scroll by up to a
/// page, in any direction, a wheel tick, a key press or a page jump, finds
/// the area it brings in already drawn, and a fling keeps a frame ahead as
/// long as it moves less than a viewport per frame. The larger side serves
/// both axes, so the margin does not depend on the scroll direction, which
/// the frame does not know before the input. The added pixel keeps a box
/// that ends exactly a viewport away (edges rounded to the pixel grid)
/// inside. Ink layout does not place (shadows, outlines, glyph overhang) is
/// taken to reach less than a viewport past its box: CSS bounds none of it,
/// so ink farther out is the known limit of this margin.
pub fn cull_distance_for(viewport: Size<Pixels>) -> Pixels {
    viewport.width.max(viewport.height) + px(1.)
}

/// KaminIDE patch: `bounds` grown by `distance` on every side.
pub fn grown_by(bounds: Bounds<Pixels>, distance: Pixels) -> Bounds<Pixels> {
    Bounds {
        origin: point(bounds.origin.x - distance, bounds.origin.y - distance),
        size: size(bounds.size.width + distance * 2., bounds.size.height + distance * 2.),
    }
}

impl Window {
    /// KaminIDE patch: how far outside the content mask paint is still drawn
    /// (`cull_distance_for` of the viewport).
    pub fn cull_distance(&self) -> Pixels {
        cull_distance_for(self.viewport_size())
    }

    /// KaminIDE patch: the window-space rect outside which nothing needs to be
    /// drawn: the content mask grown by the cull distance (see the module).
    pub fn cull_rect(&self) -> Bounds<Pixels> {
        grown_by(self.content_mask().bounds, self.cull_distance())
    }

    /// KaminIDE patch: the window-space bounds of the image of `bounds`, given
    /// in the current paint space, under the current transformation.
    pub fn bounds_in_window(&self, bounds: Bounds<Pixels>) -> Bounds<Pixels> {
        if self.transformation_stack.is_empty() {
            return bounds;
        }
        let m = self.current_transformation();
        let s = self.scale_factor().max(0.01);
        let corners = [bounds.origin, bounds.top_right(), bounds.bottom_left(), bounds.bottom_right()]
            .map(|p| m.apply(point(p.x * s, p.y * s)));
        let (mut lo, mut hi) = (corners[0], corners[0]);
        for c in &corners[1..] {
            lo = point(lo.x.min(c.x), lo.y.min(c.y));
            hi = point(hi.x.max(c.x), hi.y.max(c.y));
        }
        Bounds::from_corners(point(lo.x / s, lo.y / s), point(hi.x / s, hi.y / s))
    }

    /// The window rect of the subtree of layout node `id`, whose border box
    /// prepaint places at `bounds`, when it lies outside the cull rect (see
    /// the module); `None` when the subtree must be drawn.
    pub fn far_subtree(&mut self, id: LayoutId, bounds: Bounds<Pixels>) -> Option<Bounds<Pixels>> {
        if !self.plane_contexts.is_empty() {
            PLANE_REFUSALS.with(|n| n.set(n.get() + 1));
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
        let mut rect = Bounds { origin: origin + extent.origin, size: extent.size };
        let mut visible = self.content_mask().bounds;
        // Prepaint of a transformed subtree runs in its local space under a
        // hit scope (`with_hitbox_transform`): the rect and what is visible
        // of it are carried out scope by scope, each one clipped by the clip
        // its parent had at entry, to the space the outermost scope entered.
        let mut scope = self.hit_scope.as_deref();
        while let Some(s) = scope {
            rect = s.forward.map_bounds(rect);
            visible = s.forward.map_bounds(visible).intersect(&s.clip);
            scope = s.parent.as_deref();
        }
        let rect = self.bounds_in_window(rect);
        (!rect.intersects(&grown_by(visible, self.cull_distance()))).then_some(rect)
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
