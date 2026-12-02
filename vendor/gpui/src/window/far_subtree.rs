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
//! leaves that rect, and the host builds again. Under a transform, a mask
//! map or a plane the paint is not at its layout place, and a group or a
//! captured segment may be drawn at another place later: nothing is skipped
//! there. An opacity or an exact element offset moves no paint.

use super::*;

thread_local! {
    /// Subtrees given a cull owner outside the root paint environment.
    static ENV_REFUSALS: std::cell::Cell<[u64; 3]> = const { std::cell::Cell::new([0; 3]) };
}

/// KaminIDE patch: the subtrees given a cull owner that were drawn because
/// they lay outside the root paint environment since the last call, by
/// cause: a transform or mask, a group, a segment capture (DevTools work
/// counters tell why far subtrees are drawn).
pub fn take_far_env_refusals() -> [u64; 3] {
    ENV_REFUSALS.with(|n| n.replace([0; 3]))
}

impl Window {
    /// The window rect of the subtree of layout node `id`, whose border box
    /// prepaint places at `bounds`, when it lies far from the content mask
    /// (see the module); `None` when the subtree must be drawn.
    pub fn far_subtree(&mut self, id: LayoutId, bounds: Bounds<Pixels>) -> Option<Bounds<Pixels>> {
        // Only what moves paint away from its layout place, or keeps it to
        // be drawn at another place, stops the skip: an opacity changes no
        // place, and an exact element offset only keeps layout's fraction.
        let moved = !self.transformation_stack.is_empty()
            || self.mask_map.is_some()
            || self.mask_scale.is_some()
            || !self.plane_contexts.is_empty();
        if moved || self.next_frame.scene.in_group || self.next_frame.scene.segment_capture.is_some() {
            let why = if moved {
                0
            } else if self.next_frame.scene.in_group {
                1
            } else {
                2
            };
            ENV_REFUSALS.with(|n| {
                let mut all = n.get();
                all[why] += 1;
                n.set(all)
            });
            return None;
        }
        let scale = self.scale_factor();
        let extent = self.solved_read(id, crate::solved::Read::OverflowExtent, 0, || {
            self.layout_engine.as_ref().map(|engine| engine.overflow_extent(id, scale))
        })?;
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
        let solved = id.stub_index().is_some() || self.solved_layout_recording();
        if !solved {
            if let Some(engine) = self.layout_engine.as_ref() {
                engine.subtree_line_fits(id, scale, &mut f);
            }
            return;
        }
        // A solved-layout mode keeps every fit of the subtree, then asks `f`.
        let fits: Vec<(Pixels, crate::LineFit)> = self.solved_read(id, crate::solved::Read::LineFits, 0, || {
            let mut all = Vec::new();
            if let Some(engine) = self.layout_engine.as_ref() {
                engine.subtree_line_fits(id, scale, &mut |width, fit| {
                    all.push((width, fit));
                    true
                });
            }
            all
        });
        for (width, fit) in fits {
            if !f(width, fit) {
                break;
            }
        }
    }
}
