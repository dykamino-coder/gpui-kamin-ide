//! KaminIDE patch: the hit entries boxes record as they paint and the query
//! that finds the element under a point over them (`scene::hits`).
//!
//! A host paints its boxes under its key space (`with_hit_space`); each box
//! records one entry (`Div::hit_key`, `record_hit`) and a paragraph one for
//! its inline boxes (`record_inline_hit`). The window keeps no hitbox per
//! box: on a pointer move the host asks `element_at`, which walks the
//! frame's entries through their indices (`hits::element_at`).

use super::*;
use crate::scene::hits::{self, Affine, ClipShape, FrameNodes, HitClip, HitEntry, HitList, HitNode, HitSide, HitTarget, InlineHit, Path, cursor_bits, key_of};

impl Frame {
    /// The scroll node an entry painted now lies under, with the offset its
    /// content has now.
    fn hit_node(&self) -> Option<HitNode> {
        let node = &self.scroll_nodes[self.recorded_node()? as usize];
        Some(HitNode { id: node.id, at: node.children_offset })
    }

    /// The frontmost entry of `space` at `p` (device pixels) in this frame:
    /// over its scene's entries and every layer's it draws.
    fn element_at(&mut self, p: Point<ScaledPixels>, space: u64, scale: f32) -> Option<HitTarget> {
        let (sources, nodes) = self.hit_sources(scale);
        hits::element_at(sources.iter().map(|(path, list)| (path.clone(), &**list)), &nodes, space, p)
    }

    /// The lists a query reads (the scene's, then each layer's) and the scroll nodes.
    fn hit_sources(&mut self, scale: f32) -> (Vec<(Path, std::rc::Rc<HitList>)>, FrameNodes) {
        let mut sources: Vec<(Path, std::rc::Rc<HitList>)> = vec![(Path::new(), self.scene.hits.seal())];
        for (at, seq, bottom, list) in self.scene.layer_hits() {
            sources.push((smallvec::smallvec![key_of(if bottom { 1 } else { 2 }, at), u64::from(seq)], list));
        }
        let mut nodes = FrameNodes::default();
        for node in &self.scroll_nodes {
            if !nodes.nodes.iter().any(|(id, _, _)| *id == node.id) {
                nodes.nodes.push((node.id, node.children_offset, node.clip.scale(scale)));
            }
        }
        // KaminIDE patch: live groups are hit where their composite shows them.
        for (id, map) in self.scene.groups.iter().filter_map(|g| g.live.as_ref()?.hit()) {
            if !nodes.live.iter().any(|(n, _)| *n == id) {
                nodes.live.push((id, hits::PlaneMap(map)));
            }
        }
        (sources, nodes)
    }
}

fn corners_of(m: &TransformationMatrix, b: Bounds<ScaledPixels>) -> Bounds<ScaledPixels> {
    let (x0, y0, x1, y1) = (b.origin.x.0, b.origin.y.0, b.origin.x.0 + b.size.width.0, b.origin.y.0 + b.size.height.0);
    let points = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)].map(|(x, y)| m.apply(point(px(x), px(y))));
    let (mut lo, mut hi) = ((f32::MAX, f32::MAX), (f32::MIN, f32::MIN));
    for q in points {
        lo = (lo.0.min(q.x.0), lo.1.min(q.y.0));
        hi = (hi.0.max(q.x.0), hi.1.max(q.y.0));
    }
    Bounds { origin: point(ScaledPixels(lo.0), ScaledPixels(lo.1)), size: size(ScaledPixels(hi.0 - lo.0), ScaledPixels(hi.1 - lo.1)) }
}

impl Window {
    /// Run `f` with the boxes it paints recording their entries in key space
    /// `space` (a number unique per document; 0 records none).
    pub fn with_hit_space<R>(&mut self, space: u64, f: impl FnOnce(&mut Self) -> R) -> R {
        let outer = std::mem::replace(&mut self.hit_space, space);
        let result = f(self);
        self.hit_space = outer;
        result
    }

    /// The key space boxes record their entries in now (`with_hit_space`).
    pub fn hit_space(&self) -> u64 {
        self.hit_space
    }

    /// Run `f` with `clip` (and the clips around it) clipping the entries it records.
    pub(crate) fn with_hit_clip<R>(&mut self, clip: Option<std::rc::Rc<HitClip>>, f: impl FnOnce(&mut Self) -> R) -> R {
        let Some(clip) = clip else { return f(self) };
        let outer = self.hit_clip.replace(clip);
        let result = f(self);
        self.hit_clip = outer;
        result
    }

    /// Run `f` with the entries it records clipped by `polygon` (logical
    /// pixels in the current transform; empty clips by none): a clip a
    /// raster mask paints, which the window cannot read back.
    pub fn with_hit_polygon<R>(&mut self, polygon: &[Point<Pixels>], f: impl FnOnce(&mut Self) -> R) -> R {
        if polygon.len() < 3 || self.hit_space == 0 {
            return f(self);
        }
        let clip = self.group_hit_clip(Bounds::default(), Corners::default(), polygon, None);
        self.with_hit_clip(clip, f)
    }

    /// The clip of the children of a box with `style` at `bounds` for hits
    /// when it clips its overflow on both axes with rounded corners: its
    /// overflow clip edge with the inner radii (css-backgrounds-3 §5.3,
    /// circular: the horizontal radius less the wider adjoining border).
    #[inline(never)]
    pub(crate) fn rounded_overflow_hit_clip(&self, style: &Style, bounds: Bounds<Pixels>) -> Option<std::rc::Rc<HitClip>> {
        if self.hit_space == 0
            || !matches!(self.invalidator.phase(), DrawPhase::Paint)
            || style.overflow.x == crate::Overflow::Visible
            || style.overflow.y == crate::Overflow::Visible
        {
            return None;
        }
        let rem = self.rem_size();
        let radii = style.corner_radii.to_pixels(rem).clamp_radii_for_quad_size(bounds.size);
        if [radii.top_left, radii.top_right, radii.bottom_right, radii.bottom_left].iter().all(|r| r.0 <= 0.) {
            return None;
        }
        let edge = style.overflow_mask(bounds, rem)?.bounds;
        let w = &style.border_widths;
        let (t, r, bo, l) = (w.top.to_pixels(rem), w.right.to_pixels(rem), w.bottom.to_pixels(rem), w.left.to_pixels(rem));
        let inner = |radius: Pixels, a: Pixels, c: Pixels| (radius - a.max(c)).max(Pixels::ZERO);
        let radii = Corners {
            top_left: inner(radii.top_left, l, t),
            top_right: inner(radii.top_right, r, t),
            bottom_right: inner(radii.bottom_right, r, bo),
            bottom_left: inner(radii.bottom_left, l, bo),
        };
        self.group_hit_clip(edge, radii, &[], None)
    }

    /// The clip of a composition group's content for hits: its `clip-path`
    /// polygon, its clip rectangle (`mask_clip`, device pixels x, y, w, h)
    /// or its rounded corners; `None` when it clips by none.
    pub(crate) fn group_hit_clip(&self, bounds: Bounds<Pixels>, radii: Corners<Pixels>, polygon: &[Point<Pixels>], mask_clip: Option<[f32; 4]>) -> Option<std::rc::Rc<HitClip>> {
        if self.hit_space == 0 {
            return None;
        }
        let scale = self.scale_factor();
        let m = self.current_transformation();
        let inverse = (m != TransformationMatrix::unit()).then(|| Affine::inverse_of(&m)).flatten();
        let rounded = [radii.top_left, radii.top_right, radii.bottom_right, radii.bottom_left].iter().any(|r| r.0 > 0.);
        let shape = if !polygon.is_empty() {
            ClipShape::Polygon { points: polygon.iter().map(|p| p.scale(scale)).collect(), inverse }
        } else if let Some([x, y, w, h]) = mask_clip {
            let rect = Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) };
            ClipShape::Rounded { rect, radii: radii.scale(scale), inverse }
        } else if rounded {
            ClipShape::Rounded { rect: bounds.scale(scale), radii: radii.scale(scale), inverse }
        } else {
            return None;
        };
        Some(std::rc::Rc::new(HitClip { shape, parent: self.hit_clip.clone() }))
    }

    /// Record the entry of a box painted now: `key` in the current key space,
    /// its border box `bounds` with `radii`, the cursor it asks for. Its
    /// transform, mask, clips and scroll node are the ones painting now.
    /// `root`: the root of the key space, under its bottom layer.
    pub fn record_hit(&mut self, key: u64, bounds: Bounds<Pixels>, radii: Corners<Pixels>, cursor: Option<CursorStyle>, root: bool) {
        self.record_hit_with(key, bounds, radii, cursor, root, None);
    }

    /// `record_hit` for a paragraph: the entry hits only over the fragments
    /// of its inline boxes, which `inline` names (`InlineHit`).
    pub fn record_inline_hit(&mut self, key: u64, bounds: Bounds<Pixels>, cursor: Option<CursorStyle>, inline: std::rc::Rc<dyn InlineHit>) {
        self.record_hit_with(key, bounds, Corners::default(), cursor, false, Some(inline));
    }

    #[inline(never)]
    fn record_hit_with(&mut self, key: u64, bounds: Bounds<Pixels>, radii: Corners<Pixels>, cursor: Option<CursorStyle>, root: bool, inline: Option<std::rc::Rc<dyn InlineHit>>) {
        self.invalidator.debug_assert_paint();        if self.hit_space == 0 || key == 0 {
            return;
        }
        let scale = self.scale_factor();
        let m = self.current_transformation();
        let local = bounds.scale(scale);
        let flat = m == TransformationMatrix::unit();
        let inverse = match flat {
            true => None,
            // An edge-on box covers no point.
            false => match Affine::inverse_of(&m) {
                Some(inverse) => Some(inverse),
                None => return,
            },
        };
        let placed = if flat { local } else { corners_of(&m, local) };
        let rect = placed.intersect(&self.content_mask().scale(scale).bounds);
        if rect.is_empty() {
            return;
        }
        let rounded = [radii.top_left, radii.top_right, radii.bottom_right, radii.bottom_left].iter().any(|r| r.0 > 0.);
        let side = (!flat || rounded || self.hit_clip.is_some() || inline.is_some()).then(|| HitSide {
            local,
            inverse,
            radii: rounded.then(|| radii.scale(scale)),
            clip: self.hit_clip.clone(),
            inline,
        });
        let node = self.next_frame.hit_node();
        let entry = HitEntry { owner: key, rect, at: 0, aux: cursor_bits(cursor) };
        self.next_frame.scene.push_hit(self.hit_space, scale, entry, root, side, node);
    }

    /// The element of key space `space` under `position` (window pixels):
    /// the frontmost entry painted there, its cursor and whether the point
    /// is over text. During paint it is that of the frame being painted
    /// (what was painted so far), else that of the rendered frame.
    pub fn element_at(&mut self, position: Point<Pixels>, space: u64) -> Option<HitTarget> {
        let scale = self.scale_factor();
        let frame = match self.invalidator.phase() {
            DrawPhase::Paint => &mut self.next_frame,
            _ => &mut self.rendered_frame,
        };
        frame.element_at(position.scale(scale), space, scale)
    }

    /// Every entry of the rendered frame `element_at` tests at `position`,
    /// with its key and verdict (diagnostics).
    #[doc(hidden)]
    pub fn hit_trace(&mut self, position: Point<Pixels>, space: u64) -> Vec<String> {
        let scale = self.scale_factor();
        let (sources, nodes) = self.rendered_frame.hit_sources(scale);
        hits::trace_at(sources.iter().map(|(path, list)| (path.clone(), &**list)), &nodes, space, position.scale(scale))
    }

    /// The number of hitboxes the rendered frame inserted (tests, benches).
    pub fn rendered_hitbox_count(&self) -> usize {
        self.rendered_frame.hitboxes.len()
    }

    /// The cursor the rendered frame asks for at the mouse position (tests).
    pub fn rendered_cursor_style(&self) -> Option<CursorStyle> {
        self.rendered_frame.cursor_style(self)
    }
}
