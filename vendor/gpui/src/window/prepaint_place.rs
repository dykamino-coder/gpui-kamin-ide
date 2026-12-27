//! KaminIDE patch: the place of an element between prepaint and paint, for a
//! host that paints it earlier than the walk of the tree reaches it.
//!
//! A box with a negative stack level paints before the boxes around it that
//! its stacking context also holds (CSS 2.1 Appendix E step 3), clipped and
//! scrolled by them all the same. All prepaint comes before all paint, so the
//! place is taken in prepaint: the content mask, the rounded clips and the
//! scroll nodes opened since the context's children began (`PlaceBase`), and
//! the text style. The boxes between are no groups and no transforms, each of
//! which is a stacking context of its own, so nothing else lies between.

use super::*;
use crate::CornerClip;

/// A rounded overflow clip of the children of a box, in window pixels.
#[derive(Clone)]
pub(super) struct RoundedClip {
    /// The scroll nodes open around the box.
    nodes: usize,
    /// The clipped rectangle on the snapped mask, and the unsnapped one.
    rect: Bounds<Pixels>,
    edge: Bounds<Pixels>,
    radii: [[f32; 4]; 2],
}

/// The state of the prepaint stacks where the children of a box begin.
#[derive(Clone, Copy, Default)]
pub struct PlaceBase {
    masks: usize,
    nodes: usize,
    clips: usize,
}

/// Where an element prepainted, from a `PlaceBase` around it.
#[derive(Clone)]
pub struct PrepaintPlace {
    /// The nodes opened since the base, outermost first.
    nodes: SmallVec<[u32; 2]>,
    /// The nodes under the base: a clip counts them too.
    outer_nodes: usize,
    clips: SmallVec<[RoundedClip; 1]>,
    /// The content masks pushed since the base. Each holds those under it,
    /// but in a recording of segments, where the clips chain by segment
    /// (`segment_clip_scope`): there it is one by one.
    masks: SmallVec<[ContentMask<Pixels>; 1]>,
    text: TextStyleScope,
}

impl PrepaintPlace {
    /// Whether a scroll container lies between the base and the element.
    pub fn scrolled(&self) -> bool {
        !self.nodes.is_empty()
    }
}

/// What `with_prepaint_place` restores.
struct Entered {
    masks: usize,
    open: usize,
    curves: usize,
    curve: Option<crate::scene::Curve>,
    hit_clip: Option<Rc<crate::scene::HitClip>>,
    text: TextStyleScope,
    /// The scene position where the innermost node was entered.
    node: Option<(u32, usize, crate::scene::scroll_marks::SceneSpace)>,
}

impl Window {
    /// The base of the places of the children about to prepaint.
    pub fn place_base(&self) -> PlaceBase {
        PlaceBase {
            masks: self.content_mask_stack.len(),
            nodes: self.next_frame.scroll_node_stack.len(),
            clips: self.prepaint_clips.len(),
        }
    }

    /// The place of the element prepainting now, from `base`.
    pub fn prepaint_place(&self, base: PlaceBase) -> PrepaintPlace {
        let masks = &self.content_mask_stack[base.masks..];
        let kept = match self.segment_capture_mask() {
            Some(_) => masks,
            None => &masks[masks.len().saturating_sub(1)..],
        };
        PrepaintPlace {
            nodes: self.next_frame.scroll_node_stack[base.nodes..]
                .iter()
                .copied()
                .collect(),
            outer_nodes: base.nodes,
            clips: self.prepaint_clips[base.clips..].iter().cloned().collect(),
            masks: kept.iter().copied().collect(),
            text: self.text_style_stack.clone(),
        }
    }

    /// Note the rounded clip of the children of a box in prepaint
    /// (`with_child_style`); whether there is one.
    #[inline(never)]
    pub(super) fn note_prepaint_clip(
        &mut self,
        style: &Style,
        bounds: Bounds<Pixels>,
        mask: Bounds<Pixels>,
    ) -> bool {
        if !matches!(self.invalidator.phase(), DrawPhase::Prepaint) {
            return false;
        }
        let Some((rect, edge, rx, ry)) = self.rounded_overflow_rect(style, bounds, mask) else {
            return false;
        };
        let nodes = self.next_frame.scroll_node_stack.len();
        self.prepaint_clips.push(RoundedClip {
            nodes,
            rect,
            edge,
            radii: [rx, ry],
        });
        true
    }

    /// Paint `f`, an element prepainted at `place`, where the children of the
    /// box that gave its base begin to paint: under the clips and the scroll
    /// node the element lies in.
    pub fn with_prepaint_place<R>(
        &mut self,
        place: &PrepaintPlace,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        self.invalidator.debug_assert_paint();
        let mut entered = Entered {
            masks: self.content_mask_stack.len(),
            open: self.next_frame.scroll_paint.open.len(),
            curves: self.corner_clips_outer.len(),
            curve: self.corner_clip.clone(),
            hit_clip: self.hit_clip.clone(),
            text: mem::replace(&mut self.text_style_stack, place.text.clone()),
            node: None,
        };
        let mut clips = place.clips.iter().peekable();
        for (at, &node) in place.nodes.iter().enumerate() {
            while let Some(clip) = clips.next_if(|clip| clip.nodes <= place.outer_nodes + at) {
                self.enter_place_clip(clip);
            }
            // The masks under a node start from its interest rectangle.
            let interest = self.next_frame.scroll_nodes[node as usize].interest;
            self.open_interest(interest, true);
            let depth = self.content_mask_stack.len() - 1;
            self.next_frame.scroll_paint.open.push((node, depth));
        }
        for clip in clips {
            self.enter_place_clip(clip);
        }
        let mut scopes: SmallVec<[_; 1]> = (place.masks.iter())
            .map(|mask| self.push_content_mask(Some(*mask)))
            .collect();
        if let Some(&node) = place.nodes.last() {
            let scene = &self.next_frame.scene;
            entered.node = Some((node, scene.paint_operations.len(), scene.scroll.space));
        }
        let result = self
            .with_restore(entered, |window, entered| window.leave_place(entered), f)
            .0;
        // The scopes close in the reverse order.
        while scopes.pop().is_some() {}
        result
    }

    fn enter_place_clip(&mut self, clip: &RoundedClip) {
        let [rx, ry] = clip.radii;
        if let Some(hit) = self.rounded_hit_clip(clip.edge, rx, ry) {
            self.hit_clip = Some(hit);
        }
        if let Some(corner) = self.device_corner_clip(clip.rect, rx, ry) {
            self.set_corner_clip(corner);
        }
    }

    fn leave_place(&mut self, entered: &mut Entered) {
        if let Some((node, start, space)) = entered.node.take() {
            let scene = &self.next_frame.scene;
            let (end, here) = (scene.paint_operations.len(), scene.scroll.space);
            let at_root = scene.at_root();
            let record = &mut self.next_frame.scroll_nodes[node as usize];
            if end > start {
                // The node has not painted yet: its main range follows.
                let painted_in = *record.painted_in.get_or_insert(space);
                if painted_in == space && here == space && at_root {
                    record.more.push(start..end);
                } else {
                    record.tear();
                }
            }
        }
        self.next_frame.scroll_paint.open.truncate(entered.open);
        self.content_mask_stack.truncate(entered.masks);
        self.corner_clips_outer.truncate(entered.curves);
        self.corner_clip = entered.curve.take();
        self.hit_clip = entered.hit_clip.take();
        self.text_style_stack = mem::take(&mut entered.text);
    }

    /// `rect` with the radii `rx`, `ry` as painted under the current matrix,
    /// in device pixels; none when it clips by no curve.
    pub(super) fn device_corner_clip(
        &self,
        rect: Bounds<Pixels>,
        rx: [f32; 4],
        ry: [f32; 4],
    ) -> Option<CornerClip> {
        let scale = self.scale_factor();
        let mut clip = CornerClip {
            bounds: rect.scale(scale),
            radii_x: rx.map(|r| r * scale),
            radii_y: ry.map(|r| r * scale),
        };
        let m = self.current_transformation();
        if m != TransformationMatrix::unit() {
            clip = crate::scene::affine_transform::corner_mapped(clip, &m);
        }
        (!clip.is_none()).then_some(clip)
    }
}
