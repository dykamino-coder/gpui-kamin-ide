//! KaminIDE patch, test support: the prototype of fixed geometry (a
//! document's layout kept as data and given back without solving). A window
//! records the solved layout of each of its compute requests, nodes in
//! pre-order, and another window replays it: its compute requests take the
//! recorded layouts without solving or measuring. The tape is keyed by the
//! order of compute requests and nodes, so it holds only between two passes
//! that request the same trees; the product keys geometry by identity and
//! creates no nodes.

use super::{AvailableSpace, LayoutId, TaffyLayoutEngine};
use crate::Size;

/// One node's solved layout, and for a measured leaf what its measures made
/// for its paint (`Measure::retire_outputs`) when the tape keeps them.
#[derive(Clone)]
struct Solved {
    layout: taffy::Layout,
    shift: f32,
    outputs: Option<std::rc::Rc<dyn std::any::Any>>,
}

impl std::fmt::Debug for Solved {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Solved")
            .field("layout", &self.layout)
            .field("outputs", &self.outputs.is_some())
            .finish()
    }
}

/// Whether a window records its compute requests or replays a recording.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TapeMode {
    /// Each compute request is solved and its layouts kept.
    Record,
    /// Each compute request takes the next kept layouts.
    Replay,
}

/// The solved layouts of a window's compute requests, in request order.
#[derive(Debug)]
pub struct FixedTape {
    mode: TapeMode,
    requests: Vec<(Size<AvailableSpace>, Vec<Solved>)>,
    cursor: usize,
    outputs: bool,
    /// Requests replayed without solving.
    pub replayed: usize,
    /// Requests that found no recording of their shape and were solved.
    pub misses: usize,
    /// Measured leaves given their recorded outputs.
    pub inherited: usize,
    /// The first miss: request index, its space and nodes, the recording's.
    pub first_miss: Option<String>,
}

impl FixedTape {
    /// A tape recording the compute requests of the window it is set on;
    /// with `outputs`, also the measured leaves' outputs for their paint.
    pub fn record(outputs: bool) -> Self {
        Self {
            mode: TapeMode::Record,
            requests: Vec::new(),
            cursor: 0,
            outputs,
            replayed: 0,
            misses: 0,
            inherited: 0,
            first_miss: None,
        }
    }

    /// The recording, to be replayed from its first request.
    pub fn into_replay(self) -> Self {
        Self {
            mode: TapeMode::Replay,
            cursor: 0,
            replayed: 0,
            misses: 0,
            inherited: 0,
            first_miss: None,
            ..self
        }
    }

    /// The number of compute requests recorded.
    pub fn requests(&self) -> usize {
        self.requests.len()
    }

    /// Replay: give the subtree `root` the next recorded layouts, `false`
    /// (and a miss) when the recording has none of its shape.
    pub(crate) fn replay(
        &mut self,
        engine: &mut TaffyLayoutEngine,
        root: LayoutId,
        available: Size<AvailableSpace>,
        scale: f32,
    ) -> bool {
        if self.mode != TapeMode::Replay {
            return false;
        }
        let nodes = engine.pre_order(root);
        let fits = (self.requests.get(self.cursor))
            .is_some_and(|(space, s)| *space == available && s.len() == nodes.len());
        self.cursor += 1;
        if !fits {
            if self.first_miss.is_none() {
                let kept = self
                    .requests
                    .get(self.cursor - 1)
                    .map(|(space, s)| (*space, s.len()));
                self.first_miss = Some(format!(
                    "#{} {available:?} nodes {} vs recorded {kept:?}",
                    self.cursor - 1,
                    nodes.len()
                ));
            }
            self.misses += 1;
            return false;
        }
        engine.forget_bounds(root);
        engine.begin_geometry(root);
        for (node, solved) in nodes.into_iter().zip(&self.requests[self.cursor - 1].1) {
            engine
                .taffy
                .set_solved_layout(node.into(), solved.layout, solved.shift);
            let context = engine.taffy.get_node_context(node.into());
            if let (Some(outputs), Some(context)) = (&solved.outputs, context) {
                context
                    .measure
                    .borrow_mut()
                    .inherit_outputs(outputs.clone());
                self.inherited += 1;
            }
        }
        engine.finish_geometry(root, available, scale);
        self.replayed += 1;
        true
    }

    /// Record: keep the solved layouts of the subtree `root`.
    pub(crate) fn record_solved(
        &mut self,
        engine: &TaffyLayoutEngine,
        root: LayoutId,
        available: Size<AvailableSpace>,
    ) {
        if self.mode == TapeMode::Record {
            let nodes = engine.pre_order(root).into_iter();
            let outputs = |id: LayoutId| {
                let context = engine.taffy.get_node_context(id.into())?;
                context.measure.borrow_mut().retire_outputs()
            };
            let solved = nodes.map(|id| Solved {
                layout: *engine.taffy.unrounded_layout(id.into()),
                shift: engine.taffy.content_shift(id.into()),
                outputs: self.outputs.then(|| outputs(id)).flatten(),
            });
            self.requests.push((available, solved.collect()));
        }
    }
}

impl TaffyLayoutEngine {
    fn pre_order(&self, root: LayoutId) -> Vec<LayoutId> {
        let (mut out, mut stack) = (Vec::new(), vec![root]);
        while let Some(id) = stack.pop() {
            out.push(id);
            let kids = self.taffy.children(id.into()).expect(super::EXPECT_MESSAGE);
            stack.extend(kids.into_iter().rev().map(LayoutId::from));
        }
        out
    }

    /// The compute prelude of `compute_layout`: the subtree's absolute
    /// bounds are derived again from its new layouts.
    fn forget_bounds(&mut self, root: LayoutId) {
        self.computed_layouts.insert(root);
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            self.absolute_layout_bounds.remove(&id);
            self.absolute_unrounded.remove(&id);
            let kids = self.taffy.children(id.into()).expect(super::EXPECT_MESSAGE);
            stack.extend(kids.into_iter().map(LayoutId::from));
        }
    }
}
