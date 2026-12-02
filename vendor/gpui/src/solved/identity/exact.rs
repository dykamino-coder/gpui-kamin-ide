//! Collision-free local names interned under a permanent box and accepted fragment.

use super::Phase;
use collections::FxHashMap;
use std::{cell::RefCell, rc::Rc};

/// Document identities compare all three fields; no path hash is an identity.
#[derive(Clone, Copy, Debug, Default, Hash, PartialEq, Eq)]
pub struct LayoutFragmentIdentity {
    /// Lossless slot and generation supplied by the document's box arena.
    pub owner: u64,
    pub fragment: u32,
    pub local: u32,
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
struct Edge { parent: u64, role: u8, argument: u64, ordinal: u32 }

#[derive(Default)]
pub(crate) struct Names {
    frozen: bool,
    roots: FxHashMap<(u64, u32), u64>,
    edges: FxHashMap<Edge, u64>,
    identities: Vec<LayoutFragmentIdentity>,
    next: FxHashMap<(u64, u32), u32>,
    paths: FxHashMap<(u64, Vec<u64>), u32>,
    fragments: FxHashMap<u64, u32>,
}

impl Names {
    fn root(&mut self, owner: u64, fragment: u32) -> u64 {
        if let Some(&id) = self.roots.get(&(owner, fragment)) { return id; }
        if self.frozen { return 0; }
        let id = self.push(LayoutFragmentIdentity { owner, fragment, local: 0 });
        self.roots.insert((owner, fragment), id);
        id
    }
    fn push(&mut self, identity: LayoutFragmentIdentity) -> u64 {
        self.identities.push(identity);
        self.identities.len() as u64
    }
    fn edge(&mut self, edge: Edge) -> u64 {
        if let Some(&id) = self.edges.get(&edge) { return id; }
        if self.frozen || edge.parent == 0 { return 0; }
        let mut identity = self.identities[edge.parent as usize - 1];
        let next = self.next.entry((identity.owner, identity.fragment)).or_default();
        *next = next.checked_add(1).expect("fragment local identity exhausted");
        identity.local = *next;
        let id = self.push(identity);
        self.edges.insert(edge, id);
        id
    }
    pub(crate) fn identity(&self, id: u64) -> Option<LayoutFragmentIdentity> {
        self.identities.get(id.checked_sub(1)? as usize).copied()
    }
    pub(crate) fn freeze(&mut self) { self.frozen = true; }
    pub(crate) fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{table, vec};
        let path = "layout/solved/identities";
        table::<((u64, u32), u64)>(sink, path, self.roots.capacity());
        table::<(Edge, u64)>(sink, path, self.edges.capacity());
        vec(sink, path, &self.identities);
        table::<((u64, u32), u32)>(sink, path, self.next.capacity());
        table::<((u64, Vec<u64>), u32)>(sink, path, self.paths.capacity());
        table::<(u64, u32)>(sink, path, self.fragments.capacity());
        for (_, path) in self.paths.keys() { vec(sink, "layout/solved/fragment-addresses", path); }
    }
}

struct Scope {
    node: u64, key: u64, created: u32, requested: u32, measure: bool,
    entered: FxHashMap<u64, u32>,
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
            names, stack: vec![Scope { node: root, key: root, created: 0, requested: 0, measure: false, entered: FxHashMap::default() }],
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
    frame.names.borrow_mut().edge(Edge { parent, role, argument, ordinal })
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
        // A box can be requested by a different transport host after prepaint.
        // Its construction identity, rather than that host, owns the request.
        let identity = frame.names.borrow().identity(origin);
        let parent = identity.map_or(0, |id| frame.names.borrow_mut().root(id.owner, id.fragment));
        let seed = edge(frame, parent, 2, origin, 0);
        let ordinal = frame.stack.last_mut().unwrap().entered.entry(seed).or_default();
        let n = *ordinal;
        *ordinal += 1;
        edge(frame, seed, 3, 0, n)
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
    fn drop(&mut self) { with(|frame| { frame.stack.pop(); }); }
}
fn push(frame: &mut Frame, node: u64, key: u64, measure: bool) -> Entered {
    let measure = measure || frame.stack.last().is_some_and(|scope| scope.measure);
    frame.stack.push(Scope { node, key, created: 0, requested: 0, measure, entered: FxHashMap::default() });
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
        let mut names = frame.names.borrow_mut();
        let key = (owner, path.to_vec());
        if let Some(&number) = names.paths.get(&key) { return number; }
        if names.frozen { return u32::MAX; }
        let next = names.fragments.entry(owner).or_default();
        *next = next.checked_add(1).expect("fragment number exhausted");
        let number = *next;
        names.paths.insert(key, number);
        number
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
        let seed = edge(frame, element, 7, phase as u64, 0);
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
pub(super) fn entered_len() -> usize { with(|frame| frame.stack.iter().map(|scope| scope.entered.len()).sum()) }

#[cfg(test)]
mod tests;
