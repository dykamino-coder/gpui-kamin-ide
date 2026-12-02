//! KaminIDE patch: masks under scroll nodes (`scroll_nodes`).
//!
//! The children of a scroll node are prepainted and painted under the node's
//! interest rect instead of its clip, so their own masks (`scene::scroll_marks`)
//! cover what a replay at another offset may show. Each primitive and hitbox
//! is drawn and hit-tested with own mask ∩ the node's real clip chain.

mod viewport;

use super::*;
use crate::ScrollHandle;
use crate::scene::{Primitive, Scene, scroll_marks::SceneSpace};

/// The scroll node and own mask of a hitbox inserted under it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct HitboxMark {
    /// Index of the hitbox in the frame's `hitboxes`.
    pub(crate) index: u32,
    pub(crate) node: ScrollNodeId,
    pub(crate) own: Bounds<Pixels>,
}

impl Frame {
    /// Run `f` on the scene with the innermost open paint node as the node
    /// its commands land under (`Scene::mark_scrolled`, `mark_layer`,
    /// `mark_copied`): its id and real clip chain in scene pixels. A
    /// primitive the scene could not keep taints the node.
    pub(crate) fn with_scene_node<R>(&mut self, scale: f32, f: impl FnOnce(&mut Scene) -> R) -> R {
        let open = self.recorded_node();
        // A box's run painted again lands under the node its recording
        // landed under (`ScrollBook::run_node`): no node is open then.
        let run = self.scene.scroll.run_node.filter(|_| open.is_none());
        self.scene.scroll.open = self.scene_node(scale).or(run);
        self.scene.scroll.open_curve = self.open_curve();
        let result = f(&mut self.scene);
        self.scene.scroll.open = None;
        self.scene.scroll.open_curve = Default::default();
        // What the run's node could not take stays noted in the run's scene:
        // the recording is refused (`Window::paint_box_run`).
        if run.is_some() {
            return result;
        }
        if std::mem::take(&mut self.scene.scroll.lost) {
            if let Some(index) = open {
                self.scroll_nodes[index as usize].tear();
            }
        }
        if std::mem::take(&mut self.scene.scroll.unpivoted) {
            if let Some(index) = open {
                self.scroll_nodes[index as usize].unpivoted = true;
            }
        }
        result
    }

    /// KaminIDE patch: the rounded curve of the clip chain of the node a
    /// command painted now is marked under (`ScrollNodeRecord::curve_chain`),
    /// or of the node a box's run painted again lands under.
    pub(crate) fn open_curve(&self) -> crate::CornerClip {
        match self.recorded_node() {
            Some(index) => self.scroll_nodes[index as usize].curve_chain,
            None if self.scene.scroll.run_node.is_some() => self.scene.scroll.run_curve,
            None => Default::default(),
        }
    }

    /// The innermost open paint node a command painted now is marked under:
    /// none in a paint record while only the nodes open before it began are
    /// (`ScrollBook::record_base`), which mark its copy where it lands.
    pub(super) fn recorded_node(&self) -> Option<u32> {
        let open = &self.scroll_paint.open;
        if self.scene.scroll.record_base.is_some_and(|base| open.len() <= base) {
            return None;
        }
        open.last().map(|&(index, _)| index)
    }

    /// The node a command painted now is marked under (`recorded_node`),
    /// with its real clip chain in scene pixels.
    pub(super) fn scene_node(&self, scale: f32) -> Option<(ScrollNodeId, Bounds<ScaledPixels>)> {
        self.recorded_node().map(|index| {
            let node = &self.scroll_nodes[index as usize];
            (node.id, node.clip.scale(scale))
        })
    }
}

impl Window {
    /// Run `f` with the scroll nodes it opens recording `margin` past their
    /// clip (window pixels, each side): a host's subtree that replays scrolled
    /// (`plan_scrolled_replay`). Zero, the default, records what is visible.
    pub fn with_scroll_interest_margin<R>(&mut self, margin: Pixels, f: impl FnOnce(&mut Self) -> R) -> R {
        let outer = std::mem::replace(&mut self.scroll_interest_margin, margin);
        let result = f(self);
        self.scroll_interest_margin = outer;
        result
    }

    /// The margin `with_scroll_interest_margin` set for what runs now.
    pub fn scroll_interest_margin(&self) -> Pixels {
        self.scroll_interest_margin
    }

    /// Push a node's interest rect as the content mask of its children.
    pub(super) fn open_interest(&mut self, interest: Bounds<Pixels>, paint: bool) {
        let depth = self.content_mask_stack.len();
        self.content_mask_stack.push(ContentMask { bounds: interest });
        if !paint {
            self.next_frame.scroll_paint.depths.push(depth);
        }
    }

    /// Pop the mask `open_interest` pushed for the innermost prepaint or
    /// paint node.
    pub(super) fn close_interest(&mut self, paint: bool) {
        let pairing = &mut self.next_frame.scroll_paint;
        let depth = if paint { pairing.open.pop().map(|(_, depth)| depth) } else { pairing.depths.pop() };
        if let Some(depth) = depth {
            self.content_mask_stack.truncate(depth);
        }
    }

    /// Insert a primitive into the next frame's scene, under the innermost
    /// open paint node when there is one.
    pub(crate) fn insert_scene_primitive(&mut self, primitive: impl Into<Primitive>) {
        let scale = self.scale_factor();
        // The flat transform painted now, for a mark's move (`TransformPivot`).
        let pivot = self.transform_pivot.clone();
        let mut primitive = primitive.into();
        // KaminIDE patch: the rounded overflow clips of the boxes painting
        // now. Those inside the open paint node (`Window::corner_clip` at its
        // level) are the primitive's own and move with the node's paint;
        // those outside it are its clip chain's curve (`curve_chain`), which
        // stays with the node's clip: the mark keeps the own one and a
        // scrolled replay draws it within the chain's curve where it is then,
        // as the mask is own ∩ chain (Blink keeps a clip in its clip node's
        // space, paint_chunks_to_cc_layer.cc:578-596; WebRender in its
        // spatial node, clip.rs:1085-1092).
        let own = self.level_corner_clip();
        let fresh = primitive.corner_clip_mut().filter(|slot| slot.is_none()).map(|slot| *slot = own).is_some();
        self.next_frame.with_scene_node(scale, |scene| {
            if fresh {
                scene.scroll.curve = crate::scene::scroll_marks::chained(&mut primitive, scene.scroll.open_curve);
            }
            scene.scroll.pivot = pivot;
            scene.insert_primitive(primitive);
            (scene.scroll.pivot, scene.scroll.curve) = (None, None);
        });
    }

    /// KaminIDE patch: the rounded overflow clip of the boxes painting now at
    /// the level of the open paint node (`Window::corner_clip`); a curve set
    /// at an outer level is the clip chain's of the nodes opened since.
    pub(crate) fn level_corner_clip(&self) -> crate::CornerClip {
        let open = self.next_frame.scroll_paint.open.len();
        self.corner_clip.filter(|(_, at)| *at == open).map(|(clip, _)| clip).unwrap_or_default()
    }

    /// The pivot of the current transformation, when it is the matrix the
    /// innermost `with_transform_pivot` builds: a transform painted under it
    /// builds its own pivot on it.
    pub fn current_transform_pivot(&self) -> Option<std::rc::Rc<crate::TransformPivot>> {
        let current = self.current_transformation();
        self.transform_pivot.clone().filter(|pivot| pivot.matrix() == current)
    }

    /// Run `f` painting under the flat transform `pivot` builds (its
    /// `matrix()` the current transformation): primitives drawn through
    /// that matrix keep its inputs, so a scrolled replay moves them as a
    /// fresh paint there would build them.
    pub fn with_transform_pivot<R>(&mut self, mut pivot: crate::TransformPivot, f: impl FnOnce(&mut Self) -> R) -> R {
        pivot.motion = Some(self.scroll_motion());
        let outer = self.transform_pivot.replace(std::rc::Rc::new(pivot));
        let result = f(self);
        self.transform_pivot = outer;
        result
    }

    /// Run `f`, which copies a finished scene (a paint record) into the
    /// frame's scene, with the open paint node as the node the copies land
    /// under (`Scene::mark_copied`), as `with_scene_node` does for one
    /// primitive: a record placed under a scroll node moves with it in a
    /// scrolled replay instead of refusing it as unmarked paint.
    pub(crate) fn with_copies_marked<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        let scale = self.scale_factor();
        let place = self.level_corner_clip();
        let frame = &mut self.next_frame;
        let open = frame.recorded_node();
        frame.scene.scroll.open = frame.scene_node(scale);
        frame.scene.scroll.open_curve = frame.open_curve();
        // A record holds its own boxes' curves (`record_scene`): its copies
        // are drawn within the curve of the boxes around where they land.
        frame.scene.scroll.place = crate::scene::CurvePlace { old: Default::default(), new: place };
        // KaminIDE patch: copied hit entries land under the node too (`hits`).
        frame.scene.hits.landing = open.map(|index| {
            let node = &frame.scroll_nodes[index as usize];
            crate::scene::hits::HitNode { id: node.id, at: node.children_offset }
        });
        let result = f(self);
        let frame = &mut self.next_frame;
        frame.scene.scroll.open = None;
        (frame.scene.scroll.open_curve, frame.scene.scroll.place) = Default::default();
        frame.scene.hits.landing = None;
        if std::mem::take(&mut frame.scene.scroll.lost) {
            if let Some(index) = open {
                frame.scroll_nodes[index as usize].tear();
            }
        }
        if std::mem::take(&mut frame.scene.scroll.unpivoted) {
            if let Some(index) = open {
                frame.scroll_nodes[index as usize].unpivoted = true;
            }
        }
        result
    }

    /// The mask a hitbox inserted now is hit-tested with, and its mark when
    /// it lies under a prepaint node: own mask ∩ the node's clip.
    pub(crate) fn scroll_hitbox_mask(
        &self,
        mask: ContentMask<Pixels>,
    ) -> (ContentMask<Pixels>, Option<(ScrollNodeId, Bounds<Pixels>)>) {
        match self.next_frame.scroll_node_stack.last() {
            Some(&top) => {
                let node = &self.next_frame.scroll_nodes[top as usize];
                let real = ContentMask { bounds: mask.bounds.intersect(&node.clip) };
                (real, Some((node.id, mask.bounds)))
            }
            None => (mask, None),
        }
    }

    /// Paint something that depends on `handle`'s offset outside its node
    /// other than by a translation (a follower node moves those): a
    /// scrolled replay of a record holding it while that node moved needs a
    /// build (`plan_scrolled_replay`).
    pub fn paint_scroll_dependent(&mut self, handle: &ScrollHandle) {
        let at = self.next_frame.scene.paint_operations.len();
        let space = self.next_frame.scene.scroll.space;
        self.next_frame.scroll_dependents.push((ScrollNodeId::of(handle), at, space));
    }

    /// Paint placed against the viewport inside the open paint nodes (a
    /// `background-attachment: fixed` layer): it stays while they move, so a
    /// scrolled replay of a record holding it while any of them moved needs a
    /// build, as for `paint_scroll_dependent`.
    pub fn paint_viewport_dependent(&mut self) {
        let frame = &mut self.next_frame;
        let (at, space) = (frame.scene.paint_operations.len(), frame.scene.scroll.space);
        let nodes = &frame.scroll_nodes;
        let open = frame.scroll_paint.open.iter().map(|&(index, _)| (nodes[index as usize].id, at, space));
        frame.scroll_dependents.extend(open.collect::<Vec<_>>());
    }

    /// Whether a dependent painted in `scenes` of the rendered frame belongs
    /// (in scene `space`) to a node `moved` says moved.
    pub(crate) fn scroll_dependents_moved(&self, space: SceneSpace, scenes: &Range<usize>, moved: impl Fn(ScrollNodeId) -> bool) -> bool {
        self.rendered_frame
            .scroll_dependents
            .iter()
            .any(|&(id, at, of)| of == space && scenes.contains(&at) && moved(id))
    }
}
