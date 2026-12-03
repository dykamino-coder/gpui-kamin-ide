//! Collision-free local names interned under a permanent box and accepted fragment.

use super::Phase;
use std::{cell::RefCell, rc::Rc};

mod storage;
pub(crate) use storage::Names;
use storage::Edge;

/// Document identities compare all three fields; no path hash is an identity.
#[derive(Clone, Copy, Debug, Default, Hash, PartialEq, Eq)]
pub struct LayoutFragmentIdentity {
    /// Lossless slot and generation supplied by the document's box arena.
    pub owner: u64,
    pub fragment: u32,
    pub local: u32,
}

struct Scope {
    node: u64, key: u64, created: u32, requested: u32, measure: bool,
}
struct Frame {
    names: Rc<RefCell<Names>>,
    stack: Vec<Scope>,
    measures: u32,
}
thread_local! { static FRAME: RefCell<Option<Frame>> = const { RefCell::new(None) }; }

pub(super) struct FrameNames;
impl Drop for FrameNames {
    fn drop(&mut self) { FRAME.with(|frame| { frame.borrow_mut().take(); }); }
}
pub(super) fn begin(names: Rc<RefCell<Names>>) -> FrameNames {
    // Frame transport wrappers cannot alias the document root fragment.
    let root = names.borrow_mut().root(u64::MAX, 0);
    FRAME.with(|frame| {
        assert!(frame.borrow().is_none(), "nested document naming frame");
        *frame.borrow_mut() = Some(Frame {
            names, stack: vec![Scope { node: root, key: root, created: 0, requested: 0, measure: false }],
            measures: 0,
        });
    });
    FrameNames
}
pub(super) fn on() -> bool { FRAME.with(|frame| frame.borrow().is_some()) }
fn with<R>(f: impl FnOnce(&mut Frame) -> R) -> R {
    FRAME.with(|frame| f(frame.borrow_mut().as_mut().expect("document naming frame")))
}
fn edge(frame: &Frame, parent: u64, role: u8, argument: u64, ordinal: u32) -> u64 {
    frame.names.borrow_mut().edge(Edge { parent: u32::try_from(parent).expect("local identity"), role, argument, ordinal })
}
pub(super) fn element() -> u64 {
    with(|frame| {
        let scope = frame.stack.last_mut().unwrap();
        scope.created += 1;
        let (key, ordinal) = (scope.key, scope.created);
        edge(frame, key, 1, 0, ordinal)
    })
}
pub(super) fn named(mut origin: u64) -> u64 {
    if origin == 0 { origin = element(); }
    with(|frame| {
        let scope = frame.stack.last().unwrap();
        if scope.measure {
            return edge(frame, scope.node, 2, origin, 0);
        }
        // A box can be requested by a different transport host after prepaint.
        // Its construction identity, rather than that host, owns the request.
        let identity = frame.names.borrow().identity(origin);
        let parent = identity.map_or(0, |id| frame.names.borrow_mut().root(id.owner, id.fragment));
        let seed = edge(frame, parent, 2, origin, 0);
        // Construction already distinguishes local elements. Retrying the same
        // fragment under a frame transport must not allocate another identity.
        edge(frame, seed, 3, 0, 0)
    })
}
pub(super) fn request() -> u64 {
    with(|frame| {
        let scope = frame.stack.last_mut().unwrap();
        scope.requested += 1;
        let (parent, ordinal) = (scope.node, scope.requested);
        edge(frame, parent, 4, 0, ordinal)
    })
}
pub(super) struct Entered;
impl Drop for Entered {
    fn drop(&mut self) { with(|frame| {
        let exited = frame.stack.pop().unwrap();
        if let Some(parent) = frame.stack.iter_mut().rev().find(|scope| scope.key == exited.key) {
            parent.created = parent.created.max(exited.created);
            parent.requested = parent.requested.max(exited.requested);
        }
    }); }
}
fn push(frame: &mut Frame, node: u64, key: u64, measure: bool) -> Entered {
    let measure = measure || frame.stack.last().is_some_and(|scope| scope.measure);
    // Nested producers of one fragment share its local ordinal space. Once the
    // outer scope ends, a later rebuild starts again at the same stable names.
    let (created, requested) = frame.stack.iter().rev().find(|scope| scope.key == key)
        .map_or((0, 0), |scope| (scope.created, scope.requested));
    frame.stack.push(Scope { node, key, created, requested, measure });
    Entered
}
pub(super) fn fragment(owner: u64, fragment: u32) -> Entered {
    with(|frame| {
        let scope = frame.stack.last().unwrap();
        // Probe-local requests never consume accepted fragment or local ordinals.
        let node = if scope.measure {
            let owner = edge(frame, scope.node, 5, owner, 0);
            edge(frame, owner, 8, u64::from(fragment), 0)
        } else { frame.names.borrow_mut().root(owner, fragment) };
        push(frame, node, node, false)
    })
}
pub(super) fn fragment_number(owner: u64, path: &[u64]) -> u32 {
    if path.is_empty() || measuring() { return 0; }
    with(|frame| {
        frame.names.borrow_mut().fragment_number(owner, path)
    })
}
pub(super) fn host(key: u64) -> Entered {
    with(|frame| {
        let parent = frame.stack.last().unwrap().node;
        let node = edge(frame, parent, 6, key, 0);
        push(frame, node, node, false)
    })
}
pub(super) fn phase(element: u64, phase: Phase) -> Option<Entered> {
    (element != 0).then(|| with(|frame| {
        let scope = frame.stack.last().unwrap();
        let seed = if scope.measure {
            edge(frame, scope.node, 7, element, phase as u32)
        } else { edge(frame, element, 7, phase as u64, 0) };
        let node = seed;
        push(frame, node, node, false)
    }))
}
pub(super) fn measure() -> Entered {
    with(|frame| {
        frame.measures += 1;
        let root = frame.names.borrow_mut().root(0, u32::MAX);
        let node = edge(frame, root, 9, 0, frame.measures);
        push(frame, node, node, true)
    })
}
pub(super) fn measuring() -> bool { with(|frame| frame.stack.last().unwrap().measure) }
#[cfg(test)]
pub(super) fn entered_len() -> usize { 0 }

#[cfg(test)]
mod tests;
