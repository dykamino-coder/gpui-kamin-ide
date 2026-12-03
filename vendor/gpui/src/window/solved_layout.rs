//! KaminIDE patch: a window in a solved-layout mode (`crate::solved`). Every
//! layout request, compute request and layout read of the window passes here
//! first: serving answers stubs from the record; recording names engine nodes and keeps answers.
//! The mode is the window's, so it holds for every engine the window swaps in
//! (the frame tree, `RetainedLayout`, `with_nested_layout`).
use super::*;
use crate::solved::{LeafOutputs, Read, Session, SolvedMode, frame};
mod leaf_outputs;
impl Window {
    /// Record or serve solved layouts from the next frame on (`None`: lay out
    /// as always); returns the previous mode. A host owns the record.
    pub fn set_solved_layout(&mut self, mode: Option<SolvedMode>) -> Option<SolvedMode> {
        let old = self.solved.replace(mode.map(Session::new));
        old.map(|session| session.mode)
    }
    /// Whether this window records the layouts it solves.
    pub fn solved_layout_recording(&self) -> bool {
        self.solved.borrow().as_ref().is_some_and(|s| !s.serving())
    }

    /// Whether this window serves its layouts from a record.
    pub fn solved_layout_serving(&self) -> bool {
        self.solved.borrow().as_ref().is_some_and(Session::serving)
    }

    /// Whether the next measured leaf request takes outputs
    /// (`set_next_leaf_outputs`): only in a solved-layout mode.
    pub fn wants_leaf_outputs(&self) -> bool {
        self.solved.borrow().is_some()
    }

    /// The outputs of the next measured leaf request: a recording keeps what
    /// they hold when the frame ends, a serving window hands the recorded ones
    /// to them (`LeafOutputs::inherit`) at the request.
    pub fn set_next_leaf_outputs(&self, outputs: std::rc::Rc<dyn LeafOutputs>) {
        if let Some(session) = self.solved.borrow_mut().as_mut() {
            if let Some(previous) = &session.next_outputs {
                previous.publication_event("discarded: pending offer replaced", 0);
            }
            outputs.publication_event("offered: next measured leaf", 0);
            session.next_outputs = Some(outputs);
        }
    }

    /// Name what this draw requests while the window is in a mode: naming
    /// lasts as long as the returned guard, which `solved_end_draw` takes
    /// (and a panic drops), whatever mode the window has by then.
    pub(super) fn solved_begin_draw(&self) -> Option<frame::FrameNames> {
        self.solved.borrow().as_ref().map(|session| {
            let names = session.mode.layout().0.borrow().names.clone();
            names.map_or_else(frame::begin_frame, crate::solved::identity::begin_document)
        })
    }

    pub(super) fn solved_end_draw(&self, names: Option<frame::FrameNames>) {
        if names.is_some()
            && let Some(session) = self.solved.borrow_mut().as_mut()
        {
            session.end_frame();
        }
        drop(names);
    }

    fn current_tree(&self) -> u64 {
        self.layout_engine.as_ref().map_or(0, |e| e.layout_tree_id().raw())
    }

    /// Serving: the stub that answers this request.
    pub(super) fn solved_stub(&self, children: &[LayoutId], leaf: bool) -> Option<LayoutId> {
        let mut session = self.solved.borrow_mut();
        let session = session.as_mut().filter(|s| s.serving())?;
        Some(session.stub(frame::request(), children, leaf))
    }

    /// Recording: name the node `id` the current engine made for a request.
    pub(super) fn solved_note(&self, id: LayoutId, leaf: bool) -> LayoutId {
        if let Some(session) = self.solved.borrow_mut().as_mut().filter(|s| !s.serving()) {
            session.note(self.current_tree(), id, frame::request(), leaf);
        }
        id
    }

    /// Serving: a compute request of a stub tree, laid out from the record.
    pub(super) fn solved_compute(&self, id: LayoutId) -> bool {
        let Some(index) = id.stub_index() else {
            return false;
        };
        if let Some(session) = self.solved.borrow_mut().as_mut() {
            session.compute(index);
        }
        true
    }

    /// Recording: keep what the current engine solved for the subtree `id`.
    pub(super) fn solved_computed(&self, id: LayoutId) {
        let mut session = self.solved.borrow_mut();
        let (Some(session), Some(engine)) = (
            session.as_mut().filter(|s| s.recording_replay()),
            self.layout_engine.as_ref(),
        ) else {
            return;
        };
        let tree = engine.layout_tree_id().raw();
        engine.solved_subtree(id, &mut |node, solved| session.solved(tree, node, solved));
    }

    /// Recording: keep `value`, the answer of a read of the node `id`.
    pub(super) fn solved_keep<T: Clone + 'static>(&self, id: LayoutId, read: Read, args: u64, value: &T) {
        if let Some(session) = self.solved.borrow().as_ref().filter(|s| s.recording_replay())
            && let Some(key) = session.recorded_key(self.current_tree(), id)
        {
            session.keep_answer(key, read, args, Box::new(value.clone()));
        }
    }

    /// A read of node `id` beyond its geometry: a stub's from the record,
    /// otherwise `read`, kept while recording.
    pub(super) fn solved_read<T: Clone + Default + 'static>(
        &self,
        id: LayoutId,
        what: Read,
        args: u64,
        read: impl FnOnce() -> T,
    ) -> T {
        if let Some(index) = id.stub_index() {
            return self.solved_answer(index, what, args).unwrap_or_default();
        }
        let value = read();
        self.solved_keep(id, what, args, &value);
        value
    }

    /// A stub's recorded answer.
    pub(super) fn solved_answer<T: Clone + 'static>(&self, index: u32, what: Read, args: u64) -> Option<T> {
        self.solved.borrow().as_ref()?.answer(index, what, args)
    }

    fn with_session<R>(&self, f: impl FnOnce(&mut Session) -> R) -> R {
        f(self.solved.borrow_mut().as_mut().expect("a stub outside a serving window"))
    }

    /// A stub's window bounds before the element offset (`layout_bounds`).
    pub(super) fn solved_bounds(&self, index: u32) -> Bounds<Pixels> {
        let scale = self.scale_factor();
        self.with_session(|s| {
            let node = s.node(index);
            let [x, y] = s.absolute(index);
            crate::taffy::rounded_bounds(x, y, node.size[0], node.size[1], scale)
        })
    }

    /// A stub's unrounded absolute origin (`layout_origin_unrounded`).
    pub(super) fn solved_origin(&self, index: u32) -> Point<Pixels> {
        let scale = self.scale_factor();
        let [x, y] = self.with_session(|s| s.absolute(index));
        point(Pixels(x / scale), Pixels(y / scale))
    }

    /// A stub's place in its parent and size, unrounded (`layout_exact`).
    pub(super) fn solved_exact(&self, index: u32) -> (Point<Pixels>, Size<Pixels>) {
        let scale = self.scale_factor();
        let node = self.with_session(|s| s.node(index));
        let px = |v: f32| Pixels(v / scale);
        (
            point(px(node.location[0]), px(node.location[1])),
            size(px(node.size[0]), px(node.size[1])),
        )
    }

    /// A stub's parent stub.
    pub(super) fn solved_parent(&self, index: u32) -> Option<LayoutId> {
        self.with_session(|s| s.parent(index)).map(LayoutId::stub)
    }

    /// Place a stub tree (`set_layout_root_origin` with `root`, else
    /// `set_layout_placed_origin`): the frame's, never recorded.
    pub(super) fn solved_place(&self, index: u32, origin: Point<Pixels>, root: bool) {
        let scale = self.scale_factor();
        self.with_session(|s| s.place(index, [origin.x.0 * scale, origin.y.0 * scale], root));
    }

    /// The bounds of a stub and every stub below it, depth first in child
    /// order (`subtree_layout_bounds`).
    pub(super) fn solved_subtree_bounds(&self, root: u32) -> Vec<Bounds<Pixels>> {
        let mut out = Vec::new();
        let mut stack = vec![root];
        while let Some(index) = stack.pop() {
            out.push(self.solved_bounds(index));
            let kids = self.with_session(|s| s.children(index));
            stack.extend(kids.into_iter().rev());
        }
        out
    }

    /// The stub of `parent` named as the recorded node `identity` was.
    pub(super) fn solved_child_named(&self, parent: u32, identity: u64) -> Option<LayoutId> {
        self.with_session(|s| s.child_named(parent, identity)).map(LayoutId::stub)
    }

    /// Recording: the identity of the node `id` of the current engine.
    pub(super) fn solved_identity(&self, id: LayoutId) -> u64 {
        if let Some(index) = id.stub_index() {
            return self.with_session(|s| s.identity(index));
        }
        let session = self.solved.borrow();
        let found = session.as_ref().and_then(|s| s.recorded_key(self.current_tree(), id));
        found.map_or(0, |(identity, _)| identity)
    }

    /// The stub tree's identity (`layout_tree_id` of a serving window).
    pub(super) fn solved_tree(&self) -> Option<crate::LayoutTreeId> {
        self.solved.borrow().as_ref().filter(|s| s.serving()).map(|s| s.tree)
    }

    /// A read of completed geometry for `tree` (`final_layout` and the like):
    /// a stub answers for its frame's tree only; a node of an engine keeps
    /// the answer for its own tree.
    pub(super) fn solved_final<T: Clone + 'static>(
        &self,
        id: LayoutId,
        tree: crate::LayoutTreeId,
        what: Read,
        args: u64,
        read: impl FnOnce() -> Option<T>,
    ) -> Option<T> {
        if let Some(index) = id.stub_index() {
            if self.solved_tree() != Some(tree) {
                return None;
            }
            return self.solved_answer::<Option<T>>(index, what, args).flatten();
        }
        let value = read();
        if self.layout_engine.as_ref().is_some_and(|e| e.layout_tree_id() == tree) {
            self.solved_keep(id, what, args, &value);
        }
        value
    }

    /// Recording: the flex lines of the parent of `child`, with the identity
    /// of each item (a serving frame names its own stubs for them).
    pub(super) fn solved_keep_flex(&self, child: LayoutId, layout: Option<&crate::FlexLayout>) {
        if !self.solved.borrow().as_ref().is_some_and(Session::recording_replay) {
            return;
        }
        let value = layout.map(|layout| {
            let items = layout.lines.iter().flat_map(|line| &line.items);
            let ids: Vec<u64> = items.map(|item| self.solved_identity(item.id)).collect();
            (layout.clone(), ids)
        });
        self.solved_keep(child, Read::ParentFlexLayout, 0, &value);
    }

    /// Serving: the recorded flex lines of a stub's parent, items named by
    /// this frame's stubs, the origin this frame's.
    pub(super) fn solved_parent_flex(&self, index: u32) -> Option<(Point<Pixels>, crate::FlexLayout)> {
        let answer = self.solved_answer::<Option<(crate::FlexLayout, Vec<u64>)>>(index, Read::ParentFlexLayout, 0);
        let (mut layout, ids) = answer.flatten()?;
        let parent = self.with_session(|s| s.parent(index))?;
        let mut ids = ids.into_iter();
        for line in &mut layout.lines {
            line.items.retain_mut(|item| {
                let found = self.solved_child_named(parent, ids.next().unwrap_or(0));
                if found.is_none() {
                    crate::solved::miss(|| format!("flex item of {}", self.with_session(|s| s.describe(index))));
                }
                item.id = found.unwrap_or(item.id);
                found.is_some()
            });
        }
        Some((self.solved_origin(parent) + self.element_offset(), layout))
    }

    /// Serving: recorded grid tracks of a stub's read, at the origin of the
    /// stub `origin_of` in this frame.
    #[allow(clippy::type_complexity)]
    pub(super) fn solved_tracks(
        &self,
        index: u32,
        origin_of: LayoutId,
        what: Read,
    ) -> Option<(Point<Pixels>, Vec<(f32, f32)>, Vec<(f32, f32)>)> {
        type Tracks = Option<(Vec<(f32, f32)>, Vec<(f32, f32)>)>;
        let (cols, rows) = self.solved_answer::<Tracks>(index, what, 0).flatten()?;
        let origin = self.solved_origin(origin_of.stub_index()?) + self.element_offset();
        Some((origin, cols, rows))
    }
}
