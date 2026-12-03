//! KaminIDE patch: a window's solved-layout state for the frame it draws
//! (`crate::solved`): while recording, the identities of its layout nodes and
//! the measured leaves whose outputs it keeps; while serving, the stubs that
//! stand for nodes (no Taffy node) and their absolute places in this frame.

use super::record::{AnswerKey, LeafOutputs, Read, SolvedMode, SolvedNode};
use super::work::{count, miss};
use crate::LayoutId;
use collections::FxHashMap;
use std::any::Any;
use std::rc::Rc;

#[path = "describe.rs"]
mod describe;
mod publication;

const NONE: u32 = u32::MAX;

/// A serving frame's node: what a request named, where it hangs, how often
/// it was laid out, and where this frame placed it.
struct Stub {
    identity: u64,
    pass: u16,
    parent: u32,
    first: u32,
    next: u32,
    root_origin: Option<[f32; 2]>,
    placed: Option<[f32; 2]>,
    abs: Option<[f32; 2]>,
}

pub(crate) struct Session {
    pub(crate) mode: SolvedMode,
    /// The outputs of the next measured leaf request (`set_next_leaf_outputs`).
    pub(crate) next_outputs: Option<Rc<dyn LeafOutputs>>,
    /// Recording: (engine tree, node) → (identity, layouts so far).
    ids: FxHashMap<(u64, LayoutId), (u64, u16)>,
    leaves: Vec<(u64, Rc<dyn LeafOutputs>)>,
    stubs: Vec<Stub>,
    /// Serving: the tree identity of the stubs, new each frame.
    pub(crate) tree: crate::LayoutTreeId,
}

impl Session {
    pub(crate) fn new(mode: SolvedMode) -> Self {
        assert!(!matches!(&mode, SolvedMode::Record(layout) if layout.0.borrow().sealed),
            "an accepted layout is immutable");
        Self {
            mode,
            next_outputs: None,
            ids: FxHashMap::default(),
            leaves: Vec::new(),
            stubs: Vec::new(),
            tree: crate::LayoutTreeId::fresh(),
        }
    }

    pub(crate) fn serving(&self) -> bool {
        matches!(self.mode, SolvedMode::Serve(_))
    }

    // Recording.

    pub(crate) fn note(&mut self, tree: u64, id: LayoutId, identity: u64, leaf: bool) {
        if self.discard_probe(identity) {
            if let Some(outputs) = self.next_outputs.take() {
                outputs.publication_event("discarded: intrinsic probe at handoff", identity);
            }
            return;
        }
        self.ids.insert((tree, id), (identity, 0));
        if let Some(outputs) = self.next_outputs.take() {
            if leaf {
                outputs.publication_event("handed to owner: measured leaf", identity);
                self.leaves.push((identity, outputs));
            } else {
                outputs.publication_event("discarded: pending output consumed by nonleaf", identity);
            }
        }
    }

    /// A node of engine tree `tree` was laid out (again) with `node`.
    pub(crate) fn solved(&mut self, tree: u64, id: LayoutId, node: SolvedNode) {
        if let Some((identity, pass)) = self.ids.get_mut(&(tree, id)) {
            *pass = pass.saturating_add(1);
            let key = (*identity, *pass);
            self.mode.layout().0.borrow_mut().nodes.insert(key, node);
        }
    }

    pub(crate) fn recorded_key(&self, tree: u64, id: LayoutId) -> Option<(u64, u16)> {
        self.ids.get(&(tree, id)).copied()
    }

    pub(crate) fn keep_answer(&self, (node, pass): (u64, u16), read: Read, args: u64, value: Box<dyn Any>) {
        if self.discard_probe(node) { return; }
        let key = AnswerKey { node, pass, read, args };
        self.mode.layout().0.borrow_mut().answers.insert(key, value);
    }

    // Serving.

    /// A stub for a request named `identity` with `children` (stubs of this frame).
    pub(crate) fn stub(&mut self, identity: u64, children: &[LayoutId], leaf: bool) -> LayoutId {
        let index = self.stubs.len() as u32;
        let mut first = NONE;
        for child in children.iter().rev() {
            if let Some(c) = child.stub_index() {
                let c = &mut self.stubs[c as usize];
                c.parent = index;
                c.next = first;
                first = child.stub_index().unwrap_or(NONE);
            }
        }
        self.stubs.push(Stub {
            identity,
            pass: 0,
            parent: NONE,
            first,
            next: NONE,
            root_origin: None,
            placed: None,
            abs: None,
        });
        count(|w| w.solved_nodes += 1);
        if let Some(outputs) = self.next_outputs.take().filter(|_| leaf) {
            let record = self.mode.layout().0.borrow();
            if let Some(kept) = record.outputs.get(&identity) {
                outputs.inherit(&kept.value);
                if !outputs.matches(&kept.value) {
                    count(|work| work.flow_output_mismatches += 1);
                }
            }
        }
        LayoutId::stub(index)
    }

    fn kids(&self, index: u32) -> impl Iterator<Item = u32> + '_ {
        let first = Some(self.stubs[index as usize].first).filter(|&c| c != NONE);
        std::iter::successors(first, |&c| Some(self.stubs[c as usize].next).filter(|&n| n != NONE))
    }

    fn subtree(&self, root: u32) -> Vec<u32> {
        let (mut out, mut stack) = (Vec::new(), vec![root]);
        while let Some(i) = stack.pop() {
            out.push(i);
            stack.extend(self.kids(i));
        }
        out
    }

    /// A compute request: the subtree is laid out once more, from the record.
    pub(crate) fn compute(&mut self, root: u32) {
        for i in self.subtree(root) {
            let stub = &mut self.stubs[i as usize];
            stub.pass = stub.pass.saturating_add(1);
            stub.abs = None;
        }
    }

    pub(crate) fn place(&mut self, index: u32, origin: [f32; 2], root: bool) {
        let stub = &mut self.stubs[index as usize];
        if root {
            stub.root_origin = Some(origin);
        } else {
            stub.placed = Some(origin);
        }
        for i in self.subtree(index) {
            self.stubs[i as usize].abs = None;
        }
    }

    pub(crate) fn key(&self, index: u32) -> (u64, u16) {
        let stub = &self.stubs[index as usize];
        (stub.identity, stub.pass)
    }

    /// The recorded geometry of a stub, counted as a hit or a miss.
    pub(crate) fn node(&self, index: u32) -> SolvedNode {
        let found = self.lookup(index);
        match found {
            Some(_) => count(|w| w.solved_hits += 1),
            None => miss(|| format!("geometry of {}", self.describe(index))),
        }
        found.unwrap_or_default()
    }

    fn lookup(&self, index: u32) -> Option<SolvedNode> {
        let key = self.key(index);
        self.mode.layout().0.borrow().nodes.get(&key).copied()
    }

    pub(crate) fn parent(&self, index: u32) -> Option<u32> {
        Some(self.stubs[index as usize].parent).filter(|&p| p != NONE)
    }

    /// The children of a stub, in request order.
    pub(crate) fn children(&self, index: u32) -> Vec<u32> {
        self.kids(index).collect()
    }

    /// The child of `parent` named `identity`.
    pub(crate) fn child_named(&self, parent: u32, identity: u64) -> Option<u32> {
        self.kids(parent).find(|&c| self.stubs[c as usize].identity == identity)
    }

    pub(crate) fn identity(&self, index: u32) -> u64 {
        self.stubs[index as usize].identity
    }

    /// The unrounded absolute place of a stub, physical pixels, as the
    /// engine's `layout_bounds` derives it: from the parent's place and its
    /// content shift, or the root origin, unless the stub was placed.
    pub(crate) fn absolute(&mut self, index: u32) -> [f32; 2] {
        if let Some(abs) = self.stubs[index as usize].abs {
            return abs;
        }
        let stub = &self.stubs[index as usize];
        let (parent, root, placed) = (stub.parent, stub.root_origin, stub.placed);
        let abs = match placed {
            Some(placed) => placed,
            None => {
                let base = if parent == NONE {
                    root.unwrap_or_default()
                } else {
                    let [x, y] = self.absolute(parent);
                    [x, y + self.lookup(parent).unwrap_or_default().shift]
                };
                let location = self.lookup(index).unwrap_or_default().location;
                [base[0] + location[0], base[1] + location[1]]
            }
        };
        self.stubs[index as usize].abs = Some(abs);
        abs
    }

    /// A recorded answer of a stub's read, counted as a hit or a miss.
    pub(crate) fn answer<T: Clone + 'static>(&self, index: u32, read: Read, args: u64) -> Option<T> {
        let (node, pass) = self.key(index);
        let key = AnswerKey { node, pass, read, args };
        let found = (self.mode.layout().0.borrow().answers.get(&key))
            .and_then(|value| value.downcast_ref::<T>().cloned());
        match found {
            Some(_) => count(|w| w.solved_hits += 1),
            None => miss(|| format!("{read:?} ({args:#x}) of {}", self.describe(index))),
        }
        found
    }
}
