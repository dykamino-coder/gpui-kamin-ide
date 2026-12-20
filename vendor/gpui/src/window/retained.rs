//! KaminIDE patch: host-keyed retained subtrees across frames.
//!
//! Entity views are cached by `Context::notify`; a host engine that owns its
//! own invalidation (a document with dirty bits) needs the same reuse keyed by
//! its inputs instead. The host records the prepaint and paint index ranges of
//! a subtree, stores them in element state (which only survives a frame in
//! which it was accessed), and replays them while every input it keys on is
//! unchanged. GPUI reports which recorded ranges are replayable at all and the
//! window inputs (events, focus) the host cannot observe itself.

use super::*;

/// Prepaint output of a subtree in the frame that recorded it, its bounds
/// packed in 32-bit words (KaminIDE patch: a host keeps one per record).
#[derive(Clone, Default)]
pub struct RetainedPrepaint(pub(super) Range<PackedPrepaintIndex>);

/// Paint output of a subtree in the frame that recorded it.
#[derive(Clone, Default)]
pub struct RetainedPaint {
    pub(super) range: Range<PackedPaintIndex>,
    pub(super) replayable: bool,
    /// Mouse listeners and element state reads of the range that open ink
    /// sinks allowed (`Window::offscreen_inert`): a replay copies the same
    /// ones, inert under the same guarantee, and allows them again, or a
    /// replayed subtree would taint the sinks of the subtrees around it.
    pub(super) allowed: (u32, u32),
    /// The composition groups it made: an index range of the frame's list.
    pub(super) groups: (u32, u32),
    /// KaminIDE patch: the curve node of the boxes around where it painted
    /// (`Window::corner_clip`), the parent of its own boxes' nodes: a copy
    /// landing under another node puts them under that one instead
    /// (`scene::CurveLanding`); its curves stay apart from the place's by
    /// construction. Default: no curve around it.
    pub(super) place: crate::scene::Curve,
}

impl RetainedPrepaint {
    /// Whether a whole-subtree replay kept the window slots of nested draws
    /// in place. Deferred draws run outside this span. Text layout uses have
    /// their own cache order; the caller checks each nested record below.
    pub fn preserves_window_slots(&self, source: &Self) -> bool {
        let range = self.range();
        self.0.start.0 == source.0.start.0
            && self.0.end.0 == source.0.end.0
            && range.start.deferred_draws_index == range.end.deferred_draws_index
    }

    /// No nested cache keys need to be looked up in an older text frame.
    pub fn has_no_line_layouts(&self, paint: &RetainedPaint) -> bool {
        self.0.start.1 == self.0.end.1 && paint.range.start.line == paint.range.end.line
    }

    pub(super) fn of(range: Range<PrepaintStateIndex>) -> Self {
        Self(range.start.pack()..range.end.pack())
    }

    pub(crate) fn range(&self) -> Range<PrepaintStateIndex> {
        self.0.start.unpack()..self.0.end.unpack()
    }
}

impl RetainedPaint {
    /// Whether a whole-subtree replay kept the paint slots of nested draws
    /// in place. The caller owns the nested scene and checks its version.
    pub fn preserves_window_slots(&self, source: &Self) -> bool {
        let same = |index: PackedPaintIndex, old: PackedPaintIndex| {
            PackedPaintIndex { line: old.line, ..index } == old
        };
        same(self.range.start, source.range.start) && same(self.range.end, source.range.end)
    }

    pub(super) fn of(range: Range<PaintIndex>, replayable: bool, allowed: (u32, u32)) -> Self {
        Self { range: range.start.pack()..range.end.pack(), replayable, allowed, groups: (0, 0), place: Default::default() }
    }

    /// The place `record` painted in, for its copy landed at the same place.
    pub(super) fn placed_as(mut self, record: &RetainedPaint) -> Self {
        self.place = record.place.clone();
        self
    }

    /// A copy landed under curve node `place`.
    pub(super) fn landed_in(mut self, place: crate::scene::Curve) -> Self {
        self.place = place;
        self
    }

    pub(crate) fn range(&self) -> Range<PaintIndex> {
        self.range.start.unpack()..self.range.end.unpack()
    }

    /// This record's frame state (listeners, element states, ...) with the
    /// commands of `inner`, recorded inside the scene layer this record drew:
    /// `inner` indexes that layer's scene, which a plain replay of this record
    /// keeps, while the frame state moves with each replay.
    pub fn in_layer(&self, inner: &RetainedPaint) -> RetainedPaint {
        let (mut range, layer) = (self.range(), inner.range());
        range.start.scene_index = layer.start.scene_index;
        range.end.scene_index = layer.end.scene_index;
        (range.start.hit_at, range.end.hit_at) = (layer.start.hit_at, layer.end.hit_at);
        (range.start.hit_index, range.end.hit_index) = (layer.start.hit_index, layer.end.hit_index);
        let paint = RetainedPaint { groups: self.groups, ..RetainedPaint::of(range, self.replayable && inner.replayable, self.allowed) };
        paint.placed_as(self)
    }

    /// Whether these commands can be copied into a later frame unchanged and
    /// made no composition group (`replayable_with_groups`): isolated scenes
    /// are discarded by their owner, so they never replay.
    pub fn replayable(&self) -> bool {
        self.replayable && self.groups.0 == self.groups.1
    }

    /// Extend this output by `next`, recorded right after it in the same
    /// frame: one replay of the joined range copies exactly the commands of
    /// both, in order. `false` leaves this output unchanged when `next` does
    /// not start where this one ends, or painted under another curve node
    /// (one landing takes one place).
    pub fn append(&mut self, next: &RetainedPaint) -> bool {
        if self.range.end != next.range.start || self.place.id() != next.place.id() {
            return false;
        }
        self.range.end = next.range.end;
        self.replayable &= next.replayable && self.join_groups(next);
        self.allowed.0 = self.allowed.0.wrapping_add(next.allowed.0);
        self.allowed.1 = self.allowed.1.wrapping_add(next.allowed.1);
        true
    }
}

impl Window {
    /// Whether the current element draws in window coordinates without an
    /// enclosing transform, opacity, mask, 3D plane, composition group or
    /// segment capture: replayed commands carry their environment baked in.
    pub fn retained_root_environment(&self) -> bool {
        self.transformation_stack.is_empty()
            && self.element_opacity == 1.0
            && self.mask_map.is_none()
            && self.mask_scale.is_none()
            && self.plane_contexts.is_empty()
            && self.exact_element_offset_depth == 0
            && !self.next_frame.scene.in_group
            && self.next_frame.scene.segment_capture.is_none()
    }

    /// Counter of window inputs that can change element state without the
    /// host's knowledge: dispatched platform events whose listeners asked for a
    /// redraw (other than for a hover style or a retained host property), and focus changes.
    pub fn interaction_epoch(&self) -> u64 {
        self.interaction_epoch
    }

    /// KaminIDE patch: run `f`, which feeds an input to a retained subtree
    /// that tracks what the input changes itself (a document restyling the
    /// element under the pointer): the redraws it asks for are no input that
    /// changed element state without the subtree's knowledge (`interaction_epoch`).
    pub fn tracked_refresh<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        let before = self.invalidator.update_count();
        let out = f(self);
        let made = self.invalidator.update_count().wrapping_sub(before);
        self.host_refreshes = self.host_refreshes.wrapping_add(made);
        out
    }
    /// Counter of redraws hover styles asked for (`notify_hover`): a retained
    /// subtree that cannot repaint its hover boxes itself compares it.
    pub fn hover_epoch(&self) -> usize {
        self.hover_notifies
    }

    /// Notify `view` that a hover style of its element changed. A retained
    /// subtree paints the hover its boxes show itself (`layer_hover_changes`),
    /// so this redraw is no input that changed element state (`interaction_epoch`).
    pub(crate) fn notify_hover(&mut self, view: crate::EntityId, cx: &mut crate::App) {
        let before = self.invalidator.update_count();
        cx.notify(view);
        let made = self.invalidator.update_count().wrapping_sub(before);
        self.hover_notifies = self.hover_notifies.wrapping_add(made);
    }

    /// Callbacks scheduled for the next frame so far in this draw. A subtree
    /// that adds one (animation frames, deferred notifications) is not settled.
    pub fn next_frame_callback_count(&self) -> usize {
        self.next_frame_callbacks.borrow().len()
    }

    /// Number of frames this window has drawn. A record made while drawing
    /// frame `n` replays only while `frame_serial() == n + 1`, i.e. while the
    /// frame it was made in is the rendered one.
    pub fn frame_serial(&self) -> u64 {
        self.frame_serial
    }

    /// Run the prepaint of a subtree and return its range in this frame.
    pub fn record_retained_prepaint<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> (R, RetainedPrepaint) {
        let start = self.prepaint_index();
        let result = f(self);
        (result, RetainedPrepaint::of(start..self.prepaint_index()))
    }

    /// Copy the prepaint output recorded in the previous frame into this one.
    /// The caller guarantees the record comes from the rendered frame.
    pub fn replay_retained_prepaint(&mut self, record: &RetainedPrepaint) -> RetainedPrepaint {
        let start = self.prepaint_index();
        self.reuse_prepaint(record.range());
        RetainedPrepaint::of(start..self.prepaint_index())
    }

    /// `replay_retained_prepaint` of a movable record (`retained_movable`)
    /// whose subtree now lies `offset` from where it was prepainted: its
    /// hitboxes move by the offset, their masks clipped by the current one.
    pub fn replay_retained_prepaint_moved(&mut self, record: &RetainedPrepaint, offset: Point<Pixels>) -> RetainedPrepaint {
        self.replay_retained_prepaint_clipped(record, offset, false)
    }

    /// KaminIDE patch: `replay_retained_prepaint_moved` whose hitbox masks
    /// are clipped by the current one at zero offset too when `clip`
    /// (`replay_retained_paint_clipped`).
    pub fn replay_retained_prepaint_clipped(&mut self, record: &RetainedPrepaint, offset: Point<Pixels>, clip: bool) -> RetainedPrepaint {
        let start = self.prepaint_index();
        self.reuse_prepaint(record.range());
        if clip || offset != Point::default() {
            let clip = self.content_mask().bounds;
            for hitbox in &mut self.next_frame.hitboxes[start.hitboxes_index..] {
                hitbox.bounds.origin += offset;
                let mask = &mut hitbox.content_mask.bounds;
                mask.origin += offset;
                *mask = mask.intersect(&clip);
            }
            // KaminIDE patch: the copied scroll nodes moved with their children.
            let frame = &mut self.next_frame;
            for node in &mut frame.scroll_nodes[start.scroll_nodes_index..] {
                node.clip.origin += offset;
                node.clip = node.clip.intersect(&clip);
            }
            // Hitboxes under a node keep their own masks moved, hit-tested
            // with own ∩ their node's clip.
            let from = frame.scroll_hitboxes.partition_point(|mark| (mark.index as usize) < start.hitboxes_index);
            for mark in &mut frame.scroll_hitboxes[from..] {
                mark.own.origin += offset;
                mark.own = mark.own.intersect(&clip);
                if let Some(node) = frame.scroll_nodes.iter().rev().find(|node| node.id == mark.node) {
                    frame.hitboxes[mark.index as usize].content_mask.bounds = mark.own.intersect(&node.clip);
                }
            }
        }
        RetainedPrepaint::of(start..self.prepaint_index())
    }

    /// Whether a record made in the rendered frame can be replayed into this
    /// one. The deferred draws it registered paint after the whole tree and
    /// copy the composition groups they made (`reuse_deferred_paint`), so
    /// only the record's own commands decide; the prepaint is kept for the
    /// hosts' call shape.
    pub fn retained_replayable(&self, _prepaint: &RetainedPrepaint, paint: &RetainedPaint) -> bool {
        paint.replayable()
    }

    /// Run the paint of a subtree and return its range in this frame.
    pub fn record_retained_paint<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> (R, RetainedPaint) {
        let root = self.retained_root_environment();
        let groups = self.next_frame.scene.groups.len();
        let start = self.paint_index();
        let before = self.next_frame.scene.ink_allowed;
        let place = self.corner_clip.clone().unwrap_or_default();
        let result = f(self);
        // Groups made at the frame's root are in its list; a layer's are in
        // the layer's own list (`grouped_layer`), copied into the frame's.
        let replayable = root && (groups == self.next_frame.scene.groups.len() || self.layer_recording.is_none());
        let after = self.next_frame.scene.ink_allowed;
        let allowed = (after.0.wrapping_sub(before.0), after.1.wrapping_sub(before.1));
        let made = groups..self.next_frame.scene.groups.len();
        // KaminIDE patch: the place it painted in (`RetainedPaint::place`).
        let paint = RetainedPaint::of(start..self.paint_index(), replayable, allowed).grouped(made).landed_in(place);
        (result, paint)
    }

    /// Copy replayable paint output recorded in the previous frame into this one.
    /// The caller guarantees the record comes from the rendered frame.
    pub fn replay_retained_paint(&mut self, record: &RetainedPaint) -> RetainedPaint {
        debug_assert!(record.replayable, "non-replayable paint record");
        let start = self.paint_index();
        let (groups, place) = self.with_curve_landing(record, Point::default(), |window| {
            let groups = window.replay_groups(record.groups(), None);
            window.reuse_paint(record.range());
            groups
        });
        self.next_frame.scene.relabel = 0;
        self.allow_replayed(record);
        RetainedPaint::of(start..self.paint_index(), true, record.allowed).grouped(groups).landed_in(place)
    }

    /// KaminIDE patch: run `f`, which copies `record`'s paint `offset` (scene
    /// pixels) from where it painted, with every curve it copies landing
    /// under the curve node of where it is now (`Scene::landing`): from the
    /// node of the place it painted in, moved with it, to the node open now
    /// (another one when a box around changed its radius or size, or it
    /// moved). Under the same node nothing is looked at. Every replay of a
    /// retained part (in place, scrolled, moved) lands through here, its
    /// commands, its groups and its scroll nodes' curves alike. Returns the
    /// node it lands under, which the copy keeps (`RetainedPaint::place`).
    pub(super) fn with_curve_landing<R>(
        &mut self,
        record: &RetainedPaint,
        offset: Point<ScaledPixels>,
        f: impl FnOnce(&mut Self) -> R,
    ) -> (R, crate::scene::Curve) {
        let place = self.corner_clip.clone().unwrap_or_default();
        let from = crate::scene::corner_clip::moved(record.place.id(), offset);
        let outer = self.next_frame.scene.scroll.place;
        if from != place.id() {
            self.next_frame.scene.scroll.place = Some(crate::scene::CurveLanding { from, to: place.id(), level: None });
        }
        let result = f(self);
        self.next_frame.scene.scroll.place = outer;
        (result, place)
    }

    /// The effects of `record` its frame allowed are allowed in this one
    /// (`RetainedPaint::allowed`).
    pub(super) fn allow_replayed(&mut self, record: &RetainedPaint) {
        let allowed = &mut self.next_frame.scene.ink_allowed;
        allowed.0 = allowed.0.wrapping_add(record.allowed.0);
        allowed.1 = allowed.1.wrapping_add(record.allowed.1);
    }
}

impl Window {
    /// Whether a record made in this frame draws the same pixels moved
    /// by any offset (`replay_retained_paint_moved`): its prepaint left no
    /// tooltip, deferred draw or element state, and no hitbox clipped by its
    /// content mask (a moved one is moved, `replay_retained_prepaint_moved`);
    /// its paint no listener, input handler, cursor style or tab stop. Those
    /// carry window positions or identities a moved copy would not update.
    pub fn retained_movable(&self, prepaint: &RetainedPrepaint, paint: &RetainedPaint) -> bool {
        let (prepaints, paints) = (prepaint.range(), paint.range());
        let (p, q) = (&prepaints.start, &prepaints.end);
        let (a, b) = (&paints.start, &paints.end);
        let hitboxes = &self.next_frame.hitboxes[p.hitboxes_index..q.hitboxes_index];
        paint.replayable()
            && hitboxes
                .iter()
                .all(|h| h.content_mask.bounds.intersect(&h.bounds) == h.bounds)
            && p.tooltips_index == q.tooltips_index
            && p.deferred_draws_index == q.deferred_draws_index
            && p.accessed_element_states_index == q.accessed_element_states_index
            && a.mouse_listeners_index == b.mouse_listeners_index
            && a.input_handlers_index == b.input_handlers_index
            && a.cursor_styles_index == b.cursor_styles_index
            && a.accessed_element_states_index == b.accessed_element_states_index
            && a.tab_handle_index == b.tab_handle_index
    }

    /// `replay_retained_paint` of a record whose subtree now lies `offset`
    /// (window pixels) from where it painted: every command is moved by the
    /// offset and clipped by the current content mask, as a paint record is
    /// placed (`Scene::replay_placed`). The caller guarantees the record is
    /// movable (`retained_movable`) and that nothing it painted was clipped
    /// where it was recorded (its ink lay inside its content mask): a moved
    /// copy cannot restore what the old mask cut off.
    pub fn replay_retained_paint_moved(
        &mut self,
        record: &RetainedPaint,
        offset: Point<Pixels>,
    ) -> RetainedPaint {
        if offset == Point::default() {
            return self.replay_retained_paint(record);
        }
        self.replay_retained_paint_clipped(record, offset)
    }

    /// KaminIDE patch: `replay_retained_paint_moved` that clips by the
    /// current content mask at any offset, zero included: a record drawn
    /// under another clip than the one it now lies under (an ancestor's clip
    /// changed while the record stayed) draws what that clip lets through.
    /// The caller guarantees what `replay_retained_paint_moved` requires.
    pub fn replay_retained_paint_clipped(
        &mut self,
        record: &RetainedPaint,
        offset: Point<Pixels>,
    ) -> RetainedPaint {
        debug_assert!(record.replayable, "non-replayable paint record");
        let start = self.paint_index();
        let scale = self.scale_factor();
        let offset = point(ScaledPixels(offset.x.0 * scale), ScaledPixels(offset.y.0 * scale));
        let clip = self.content_mask().scale(scale).bounds;
        let range = record.range();
        // The record owns the hit entries between its edges, as on a plain replay.
        let hits = range.start.hit_edge()..range.end.hit_edge();
        // A range recorded inside a scene layer is in its scene (`reuse_paint`).
        let scenes = range.start.scene_index..range.end.scene_index;
        self.text_system
            .reuse_layouts(range.start.line_layout_index..range.end.line_layout_index);
        // KaminIDE patch: its primitives drawn under the curve node of the
        // place it painted in, moved with it (`record::geometry`), land under
        // the node of where it is now (`with_curve_landing`).
        let ((), to) = self.with_curve_landing(record, offset, |window| {
            // KaminIDE patch: a copy under a scroll node is marked under it.
            match window.replay_source() {
                Some(source) => window.next_frame.with_scene_node(scale, |scene| scene.replay_moved(scenes, hits, source.scene(), offset, clip)),
                None => {
                    let prev = &window.rendered_frame.scene;
                    window.next_frame.with_scene_node(scale, |scene| scene.replay_moved(scenes, hits, prev, offset, clip))
                }
            }
        });
        // A movable record has no listener or state read to allow.
        RetainedPaint::of(start..self.paint_index(), true, (0, 0)).landed_in(to)
    }
}
/// KaminIDE patch: placed bounds of everything a retained subtree offered to
/// the scene in one frame, culled primitives included, in device pixels.
///
/// A host that skips a settled subtree may do so only where every primitive
/// of the subtree would be culled; the sink measures that ink while the
/// subtree paints. Paint deferred past the subtree (`Window::paint_ctx`
/// snapshots) keeps feeding the sinks open at capture. A sink is tainted when
/// a scope it observes does more than offer primitives: input state, element
/// state, composition groups, a non-root paint environment, accessibility.
///
/// The frame's scope sink measures several scopes in turn (`begin_scope`,
/// `Window::with_ink_scope`): paint
/// deferred past a scope feeds the scope open at capture, whose ink is no
/// longer kept; the taint of an ended scope is kept as the range of ended
/// scopes tainted so far (`scope_tainted`), which a host whose scopes follow
/// its blocks in order sees as the run of blocks around the tainted ones. The
/// sink stays the size of one that measures a single scope.
#[derive(Default)]
pub struct InkSink {
    bounds: std::cell::Cell<Bounds<ScaledPixels>>,
    /// Bit 0: the open scope (or the sink without scopes) is tainted; bit 1:
    /// `bounds` holds ink; bit 2: an ended scope beyond the range of `late`
    /// was tainted; the bits above: the open scope, 0 if none.
    state: std::cell::Cell<u32>,
    /// The first (low half) and last (high half) ended scope tainted, 0 if none.
    late: std::cell::Cell<u32>,
}

/// KaminIDE patch: the ink sinks of one host's frame, opened by number
/// (`Window::with_ink_sink`). A host that records thousands of blocks a frame
/// keeps their sinks in one list it releases when the frame's records are
/// sealed, instead of a sink inside each kept record: the measure belongs to
/// the frame, the record keeps only its result (Blink accumulates the bounds
/// of a paint chunk in the paint controller's chunk list, not in the client).
/// A sink is added while no paint measures into the list (a build), so a
/// paint never finds the list borrowed.
#[derive(Default)]
pub struct InkSinkList(std::cell::RefCell<Vec<InkSink>>);

impl InkSinkList {
    /// A new, empty sink; its number in the list.
    pub fn open(&self) -> u32 {
        let mut sinks = self.0.borrow_mut();
        sinks.push(InkSink::new());
        (sinks.len() - 1) as u32
    }

    /// `f` of sink `at`; `None` once the list was released.
    pub fn with<R>(&self, at: u32, f: impl FnOnce(&InkSink) -> R) -> Option<R> {
        self.0.borrow().get(at as usize).map(f)
    }

    /// Drop every sink and the list's storage: the frame's measures are read.
    pub fn release(&self) {
        drop(self.0.take());
    }

    fn add_in(&self, at: u32, scope: u32, bounds: Bounds<ScaledPixels>) {
        self.with(at, |sink| sink.add_in(scope, bounds));
    }

    fn taint_in(&self, at: u32, scope: u32) {
        self.with(at, |sink| sink.taint_in(scope));
    }
}

/// The ink sinks open at a point of paint: rarely more than one, and copied
/// into every deferred paint environment, so one sink stays inline. One
/// pointer and a number keep the list as small as a `Vec` (24 bytes with
/// smallvec's `union`): the scene and every paint snapshot keep their size.
pub(crate) type InkSinks = smallvec::SmallVec<[(Rc<InkSinkList>, u32); 1]>;

/// Offer `bounds` painted under scope `scope` to the open sinks `sinks`.
pub(crate) fn ink_add(sinks: &InkSinks, scope: u32, bounds: Bounds<ScaledPixels>) {
    for (list, at) in sinks {
        list.add_in(*at, scope, bounds);
    }
}

/// Taint the open sinks `sinks` in scope `scope`.
pub(crate) fn ink_taint(sinks: &InkSinks, scope: u32) {
    for (list, at) in sinks {
        list.taint_in(*at, scope);
    }
}
const INK_TAINTED: u32 = 1;
const INK_PAINTED: u32 = 2;
const INK_LATE_ALL: u32 = 4;
const INK_SCOPE_SHIFT: u32 = 3;

impl InkSink {
    const fn new() -> Self {
        Self {
            bounds: std::cell::Cell::new(Bounds {
                origin: Point { x: ScaledPixels(0.0), y: ScaledPixels(0.0) },
                size: Size { width: ScaledPixels(0.0), height: ScaledPixels(0.0) },
            }),
            state: std::cell::Cell::new(0),
            late: std::cell::Cell::new(0),
        }
    }

    /// The scope being measured, 0 if the sink never began one.
    pub(crate) fn scope(&self) -> u32 {
        self.state.get() >> INK_SCOPE_SHIFT
    }

    /// Add ink painted under scope `scope` (`Scene::ink_scope`); a sink that
    /// never began a scope takes all of it.
    pub(crate) fn add_in(&self, scope: u32, bounds: Bounds<ScaledPixels>) {
        if self.scope() != 0 && scope != self.scope() {
            return;
        }
        let state = self.state.get();
        self.bounds.set(match state & INK_PAINTED {
            0 => bounds,
            _ => self.bounds.get().union(&bounds),
        });
        self.state.set(state | INK_PAINTED);
    }

    pub(crate) fn taint_in(&self, scope: u32) {
        let open = self.scope();
        if open == 0 || scope == open {
            self.state.set(self.state.get() | INK_TAINTED);
        } else if scope > 0xffff {
            self.state.set(self.state.get() | INK_LATE_ALL);
        } else {
            let late = self.late.get();
            let (first, last) = (late & 0xffff, late >> 16);
            let first = if first == 0 { scope } else { first.min(scope) };
            self.late.set(last.max(scope) << 16 | first);
        }
    }

    /// End the scope being measured and begin a new, empty one; its id.
    pub(crate) fn begin_scope(&self) -> u32 {
        let scope = self.scope() + 1;
        self.state
            .set(scope << INK_SCOPE_SHIFT | self.state.get() & INK_LATE_ALL);
        scope
    }

    /// Whether scope `scope` may have been tainted: while open, or by paint
    /// deferred past it (the range of tainted ended scopes holds it).
    pub(crate) fn scope_tainted(&self, scope: u32) -> bool {
        let (state, late) = (self.state.get(), self.late.get());
        state & INK_LATE_ALL != 0
            || scope == self.scope() && state & INK_TAINTED != 0
            || late != 0 && (late & 0xffff..=late >> 16).contains(&scope)
    }

    /// Forget all scopes and ink: the sink measures as if new.
    pub fn clear(&self) {
        self.state.set(0);
        self.late.set(0);
    }

    /// Union of the placed bounds offered so far; `None` when nothing painted.
    pub fn bounds(&self) -> Option<Bounds<ScaledPixels>> {
        (self.state.get() & INK_PAINTED != 0).then(|| self.bounds.get())
    }

    /// Whether an observed scope had effects beyond offering primitives.
    pub fn tainted(&self) -> bool {
        self.state.get() & INK_TAINTED != 0
    }
}
thread_local! {
    /// The frame's scope sink (`Window::with_ink_scope`), kept outside
    /// `Scene::ink`: a paint snapshot holds only the scope word
    /// (`PaintCtx::ink_scope`), by which deferred paint still feeds it, and no
    /// host allocates a sink for its scopes. Reset with the scene.
    static SCOPES: InkSink = const { InkSink::new() };
}

/// `f` of the scope sink while scope `scope` (`Scene::ink_scope`) is not 0.
pub(crate) fn scoped_ink(scope: u32, f: impl FnOnce(&InkSink)) {
    if scope != 0 {
        SCOPES.with(f);
    }
}

/// A new frame: no scope of the last one is measured any more.
pub(crate) fn reset_ink_scopes() {
    SCOPES.with(InkSink::clear);
}

/// Whether ink scope `scope` of this frame (`Window::with_ink_scope`) was
/// tainted, also by paint deferred past its end.
pub fn ink_scope_tainted(scope: u32) -> bool {
    SCOPES.with(|sink| sink.scope_tainted(scope))
}

/// What one ink scope measured (`Window::with_ink_scope`).
#[derive(Clone, Copy)]
pub struct InkScope {
    /// The scope's id in this frame, for `ink_scope_tainted` after deferred paint.
    pub id: u32,
    /// Union of the placed bounds painted in the scope; `None` when nothing.
    pub bounds: Option<Bounds<ScaledPixels>>,
    /// The scope had effects beyond offering primitives (`InkSink::tainted`).
    pub tainted: bool,
}

/// Paint effects of a scope observed by open ink sinks. A cursor style bound
/// to a hitbox is not one: the frame resolves it by the hitbox hovered at its
/// end (`Frame::cursor_style`), so it does nothing while the hitbox is not
/// hovered, and a replay copies it with the hitbox (`Window::reuse_paint`).
pub(crate) struct InkProbe {
    start: PaintIndex,
    groups: usize,
    callbacks: usize,
    allowed: (u32, u32),
    clean: bool,
}

impl InkProbe {
    pub(crate) fn open(window: &Window) -> Option<Self> {
        let scene = &window.next_frame.scene;
        (!scene.ink.is_empty() || scene.ink_scope != 0).then(|| Self {
            start: window.paint_index(),
            groups: window.next_frame.scene.groups.len(),
            callbacks: window.next_frame_callback_count(),
            allowed: window.next_frame.scene.ink_allowed,
            clean: window.retained_root_environment() && !window.a11y.is_active(),
        })
    }

    pub(crate) fn close(self, window: &Window) {
        let end = window.paint_index();
        let start = &self.start;
        let allowed = window.next_frame.scene.ink_allowed;
        let quiet = self.clean
            && end.mouse_listeners_index - start.mouse_listeners_index == (allowed.0 - self.allowed.0) as usize
            && start.input_handlers_index == end.input_handlers_index
            && window.next_frame.cursor_styles[start.cursor_styles_index..end.cursor_styles_index]
                .iter()
                .all(|request| request.hitbox_id.is_some())
            && end.accessed_element_states_index - start.accessed_element_states_index
                == (allowed.1 - self.allowed.1) as usize
            && start.tab_handle_index == end.tab_handle_index
            && self.groups == window.next_frame.scene.groups.len()
            && self.callbacks == window.next_frame_callback_count();
        if !quiet {
            let scope = window.next_frame.scene.ink_scope;
            ink_taint(&window.next_frame.scene.ink, scope);
            scoped_ink(scope, |sink| sink.taint_in(scope));
        }
    }
}

impl RetainedPrepaint {
    /// Whether the recorded prepaint registered nothing a later frame could
    /// miss: no tooltips, deferred draws or element state, and only plain
    /// hitboxes. Returns the union of those hitboxes (`Some(None)` for none):
    /// a frame that skips the subtree misses them only where they lie outside
    /// the content mask, where they could not be hit.
    pub fn quiet(&self, window: &Window) -> Option<Option<Bounds<Pixels>>> {
        let range = self.range();
        let (start, end) = (&range.start, &range.end);
        let frame = &window.next_frame;
        let hitboxes = frame.hitboxes.get(start.hitboxes_index..end.hitboxes_index)?;
        let plain = hitboxes.iter().zip(start.hitboxes_index..).all(|(hitbox, index)| {
            hitbox.behavior == crate::HitboxBehavior::Normal
                && !frame.hitbox_scopes.contains_key(&hitbox.id)
                && !frame.hitbox_entry_scopes.contains_key(&index)
        });
        let quiet = plain
            && start.tooltips_index == end.tooltips_index
            && start.deferred_draws_index == end.deferred_draws_index
            && start.accessed_element_states_index == end.accessed_element_states_index;
        quiet.then(|| {
            hitboxes
                .iter()
                .map(|hitbox| hitbox.bounds)
                .reduce(|a, b| a.union(&b))
        })
    }
}

/// KaminIDE patch: the layout nodes one subtree requested in a pass
/// (`Window::capture_layout`). A later pass that keeps the root's stamp can
/// claim them whole (`Window::request_retained_layout`) instead of requesting
/// every node again: the subtree's elements need not be built. It names the
/// range of the subtree's requests in its pass, so it is a few numbers
/// (`Copy`) and holds for the next pass only; the claim renews it for the
/// pass after.
#[derive(Clone, Copy)]
pub struct RetainedSubtree {
    pub(crate) stamp: u64,
    /// The pass whose request sequence holds the nodes.
    pub(crate) pass: std::num::NonZeroU64,
    pub(crate) start: u32,
    pub(crate) len: u32,
}

impl RetainedSubtree {
    /// Number of layout nodes in the subtree.
    pub fn len(&self) -> usize {
        self.len as usize
    }

    /// Whether the subtree has no nodes (never: the root is one).
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// KaminIDE patch: an exact layout leaf standing in for a laid out subtree
/// (`Window::layout_snapshot`), valid at the device scale it was taken at.
#[derive(Clone, Copy)]
pub struct LayoutSnapshot {
    leaf: crate::taffy::ExactLeaf,
    scale: f32,
}

impl LayoutSnapshot {
    /// Device scale of the layout the snapshot was taken from.
    pub fn scale(&self) -> f32 {
        self.scale
    }

    /// Border-box width of the snapshot leaf, in logical pixels; for an
    /// unpainted box ([`Window::layout_snapshot_unpainted`]) at least the
    /// width of its content.
    pub fn width(&self) -> f32 {
        self.leaf.width() / self.scale
    }

    /// The same leaf with its width left to the parent: the stretch-fit
    /// width of a block-level box (CSS2 §10.3.3), for a host that knows the
    /// subtree's height and overflow do not depend on that width.
    pub fn stretched(self) -> Self {
        Self { leaf: self.leaf.stretched(), ..self }
    }
}

impl Window {
    /// Paint `f` with the line layouts it looks up released from the text
    /// system's frame caches: the next frame does not find them. For a
    /// subtree whose layout the host keeps while later frames do not paint
    /// it, so its shaped lines go with this paint instead of a frame later.
    pub fn with_line_layouts_released<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        crate::text_system::with_layouts_released(|| f(self))
    }

    /// Paint `f` with sink `at` of `list` measuring its ink (see [`InkSink`],
    /// [`InkSinkList`]).
    pub fn with_ink_sink<R>(
        &mut self,
        (list, at): (&Rc<InkSinkList>, u32),
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        self.next_frame.scene.ink.push((list.clone(), at));
        let probe = InkProbe::open(self);
        let result = f(self);
        if let Some(probe) = probe {
            probe.close(self);
        }
        self.next_frame.scene.ink.pop();
        result
    }

    /// KaminIDE patch: offer `bounds` (window coordinates of the root paint
    /// environment) to the open ink sinks as the ink of paint the caller
    /// skipped because the content mask would cull all of it.
    pub fn offer_ink(&mut self, bounds: Bounds<Pixels>) {
        let scene = &self.next_frame.scene;
        if scene.ink.is_empty() && scene.ink_scope == 0 {
            return;
        }
        let scaled = bounds.scale(self.scale_factor());
        let scene = &self.next_frame.scene;
        ink_add(&scene.ink, scene.ink_scope, scaled);
        scoped_ink(scene.ink_scope, |sink| sink.add_in(scene.ink_scope, scaled));
    }

    /// Paint `f` measuring its ink in a new scope of the frame's scope sink:
    /// a host that measures many subtrees in turn (one per block) needs no
    /// sink of its own, and paint deferred past the scope taints it by id
    /// (`ink_scope_tainted`). A scope opened inside another ends the outer
    /// one, which is then tainted: its later ink would go unmeasured.
    pub fn with_ink_scope<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> (R, InkScope) {
        let outer = self.next_frame.scene.ink_scope;
        let id = SCOPES.with(|sink| {
            let id = sink.begin_scope();
            if outer != 0 {
                sink.taint_in(outer);
            }
            id
        });
        self.next_frame.scene.ink_scope = id;
        let probe = InkProbe::open(self);
        let result = f(self);
        if let Some(probe) = probe {
            probe.close(self);
        }
        self.next_frame.scene.ink_scope = outer;
        let scope = SCOPES.with(|sink| match sink.scope() == id {
            true => InkScope { id, bounds: sink.bounds(), tainted: sink.tainted() },
            // A scope opened inside ended this one before its paint did.
            false => InkScope { id, bounds: None, tainted: true },
        });
        (result, scope)
    }

    /// Run paint `f`, which reports whether its mouse listeners and element
    /// state reads are inert while nothing it guards is visible: listeners
    /// that act only on a hit of a hitbox under the mouse or on a gesture the
    /// state records, and state that is at its default. Open ink sinks then
    /// allow those effects; otherwise they are tainted.
    pub fn offscreen_inert<R>(&mut self, f: impl FnOnce(&mut Self) -> (R, bool)) -> R {
        let start = self.paint_index();
        let (result, inert) = f(self);
        let end = self.paint_index();
        let scene = &mut self.next_frame.scene;
        // Allowed effects count even where no sink is open: paint in an
        // isolated scene (`with_isolated_scene`, a multicol column copy) has
        // none, and the ink probe of the paint around it (`InkProbe`)
        // compares these counts.
        if inert {
            scene.ink_allowed.0 += (end.mouse_listeners_index - start.mouse_listeners_index) as u32;
            scene.ink_allowed.1 +=
                (end.accessed_element_states_index - start.accessed_element_states_index) as u32;
        } else if !scene.ink.is_empty() || scene.ink_scope != 0 {
            ink_taint(&scene.ink, scene.ink_scope);
            scoped_ink(scene.ink_scope, |sink| sink.taint_in(scene.ink_scope));
        }
        result
    }

    /// The exact leaf of the laid out node `id`: an inflexible normal-flow item
    /// of a single-line column flex container, or a block-level box of a block
    /// container whose descendant margins do not adjoin its edges, whose
    /// overflow stays inside its border box. `None` when the node does not
    /// qualify. The snapshot is a few numbers (`Copy`).
    pub fn layout_snapshot(&self, id: LayoutId) -> Option<LayoutSnapshot> {
        // A solved-layout mode names every node by its request: no copies.
        if self.solved.borrow().is_some() {
            return None;
        }
        let leaf = self.layout_engine.as_ref()?.exact_leaf(id)?;
        Some(LayoutSnapshot { leaf, scale: self.scale_factor() })
    }

    /// The exact leaf of a laid out node that paints nothing of its own and
    /// holds its content at its inline-start edge whatever its width (an
    /// anonymous wrapper box; the caller guarantees both). Unlike
    /// [`Self::layout_snapshot`] its content may overflow its inline-end edge:
    /// the leaf takes the parent's stretch fit, at least the content's width
    /// ([`LayoutSnapshot::width`]), which the parent places and unions into
    /// its scrollable overflow exactly like the node with its content.
    pub fn layout_snapshot_unpainted(&self, id: LayoutId) -> Option<LayoutSnapshot> {
        if self.solved.borrow().is_some() {
            return None;
        }
        let leaf = self.layout_engine.as_ref()?.unpainted_leaf(id)?;
        Some(LayoutSnapshot { leaf, scale: self.scale_factor() })
    }

    /// Position in this pass's layout requests; pass it to `capture_layout`
    /// after requesting a subtree.
    pub fn layout_request_position(&self) -> usize {
        self.layout_engine
            .as_ref()
            .map_or(0, |engine| engine.request_position())
    }

    /// The nodes of the subtree `root` requested since `start`, when the frame
    /// tree keeps them (`None` otherwise).
    pub fn capture_layout(&mut self, start: usize, root: LayoutId) -> Option<RetainedSubtree> {
        // A solved-layout mode keeps geometry in its record, not in subtrees.
        if self.solved.borrow().is_some() {
            return None;
        }
        self.layout_engine.as_mut()?.capture_subtree(start, root)
    }

    /// Claim a subtree captured in the previous pass whole. `None` when a node
    /// of it changed or was dropped. A claimed `layout` becomes the capture of
    /// this pass: the caller keeps it to claim the subtree in the next one.
    /// Its leaves are not measured again: if the
    /// layout needs a new measurement, `layout_stale` reports it after
    /// `compute_layout`, and the caller must discard this layout (the frame
    /// tree drops itself at the end of such a pass).
    pub fn request_retained_layout(&mut self, layout: &mut RetainedSubtree) -> Option<LayoutId> {
        self.invalidator.debug_assert_prepaint();
        if self.solved.borrow().is_some() {
            return None;
        }
        self.layout_engine.as_mut()?.claim_subtree(layout)
    }

    /// Keep the measure functions of the leaves of `layout` (requested or
    /// claimed in this pass) for the next pass: claimed whole there, the
    /// subtree is laid out at new constraints by those functions instead of
    /// going stale. The caller vouches that they read nothing else that
    /// changes between the passes, and keeps them pass by pass. With `compact`,
    /// a host measure with a smaller form (CompactMeasure) is replaced by it;
    /// without, it stays as its request made it, so the keep allocates nothing.
    pub fn keep_retained_measures(&mut self, layout: &RetainedSubtree, compact: bool) {
        if let Some(engine) = self.layout_engine.as_mut() {
            engine.keep_measures(layout, compact);
        }
    }

    /// Let the kept measure functions of the leaves of `layout`, claimed in
    /// this pass, prepare at request time what their measures will read
    /// (`Measure::prepare`), so a host builds its measure state where a
    /// request would have built it.
    pub fn prepare_retained_measures(&mut self, layout: &RetainedSubtree) {
        if let Some(engine) = self.layout_engine.as_mut() {
            engine.prepare_measures(layout);
        }
    }

    /// Union of the layout bounds of every node of `layout` in this pass,
    /// relative to the window like [`Self::layout_bounds`].
    pub fn retained_layout_bounds(&mut self, layout: &RetainedSubtree) -> Option<Bounds<Pixels>> {
        self.invalidator.debug_assert_prepaint();
        let scale_factor = self.scale_factor();
        let mut bounds = self
            .layout_engine
            .as_mut()?
            .nodes_layout_bounds(layout, scale_factor)?;
        let offset = if self.exact_element_offset_depth > 0 {
            self.element_offset()
        } else {
            self.pixel_snap_point(self.element_offset())
        };
        bounds.origin += offset;
        Some(bounds)
    }

    /// Whether this pass measured a leaf of `layout` with a function kept
    /// from an earlier pass (`keep_retained_measures`).
    pub fn retained_remeasured(&self, layout: &RetainedSubtree) -> bool {
        self.layout_engine
            .as_ref()
            .is_none_or(|engine| engine.remeasured(layout))
    }

    /// Whether this pass measured a leaf of a subtree claimed whole.
    pub fn layout_stale(&self) -> bool {
        self.layout_engine
            .as_ref()
            .is_some_and(|engine| engine.layout_stale())
    }

    /// Request the leaf of `snapshot` in this frame's layout. The caller
    /// guarantees the device scale and the parent are those of the snapshot.
    pub fn request_snapshot_layout(&mut self, snapshot: &LayoutSnapshot) -> LayoutId {
        self.invalidator.debug_assert_prepaint();
        if let Some(id) = self.solved_stub(&[], false) {
            return id;
        }
        let id = self.layout_engine
            .as_mut()
            .expect("layout engine during request_layout")
            .request_exact_leaf(&snapshot.leaf);
        self.solved_note(id, false)
    }
}
