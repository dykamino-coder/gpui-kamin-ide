//! The flow blocks that hold given elements, and the recorded flow blocks
//! of two trees paired by identity, in the root flow and in the nested flows
//! below it (`nested`): one pairing serves every flow, as one flow reuse
//! (`FlowCx`) runs them all.

use super::super::Record;
use crate::dom::{Element, Node};
use std::{collections::HashMap, rc::Rc};

/// The flow blocks that hold the elements `ids`, at every flow level
/// (`path`); `None` if one is in no root flow block (a root box, or an
/// element out of the flow).
pub(super) fn holders(
    flow: &[Node],
    ids: &[u64],
    runs: &dyn Fn(u64) -> bool,
) -> Option<std::collections::HashSet<u64>> {
    let mut blocks = std::collections::HashSet::new();
    for &id in ids {
        let path = path(flow, id, runs)?;
        blocks.extend(path.iter().map(|&(_, e)| e.node_id));
    }
    Some(blocks)
}

/// The flow blocks holding element `id`, outermost first, with their
/// positions in their flows: the root flow's block, then, while that block
/// runs a nested flow (`runs`), its child block that holds the element.
/// `None` if no root flow block holds it.
pub(super) fn path<'a>(
    flow: &'a [Node],
    id: u64,
    runs: &dyn Fn(u64) -> bool,
) -> Option<Vec<(usize, &'a Element)>> {
    let mut path = Vec::new();
    let mut level = flow;
    loop {
        let Some(at) = holder(level, id) else {
            return (!path.is_empty()).then_some(path);
        };
        let e = block(&level[at])?;
        path.push((at, e));
        if e.node_id == id || !runs(e.node_id) {
            return Some(path);
        }
        level = e.children.as_slice();
    }
}

/// The position of the block holding a key: NodeKey has no numeric order.
fn holder(flow: &[Node], id: u64) -> Option<usize> {
    flow.iter()
        .position(|n| block(n).is_some_and(|e| holds(e, id)))
}

/// The element `n`, if it is one.
fn block(n: &Node) -> Option<&Element> {
    match n {
        Node::Element(e) => Some(e),
        Node::Text(_) => None,
    }
}

/// The subtree of `e` has the element `id`.
fn holds(e: &Element, id: u64) -> bool {
    let mut pending = vec![e];
    while let Some(e) = pending.pop() {
        if e.node_id == id {
            return true;
        }
        pending.extend(e.children.iter().filter_map(|n| match n {
            Node::Element(c) => Some(c),
            Node::Text(_) => None,
        }));
    }
    false
}

/// A recorded flow block of the old tree, its block in the new one, and
/// whether its flow's container cascades equal values in the two trees.
pub(super) type Pair<'a, 'r> = (&'r Record, &'a Element, &'a Element, bool);

/// The recorded flow blocks of the flows `old`/`new`, paired by identity,
/// and below each paired block that runs a nested flow (`runs`) those of its
/// flow. `exact`: the container of `old`/`new` cascades equal values in the
/// two trees. `container` compares a nested flow's block in the two trees:
/// `None` if its layout values differ (its children's layout inputs differ,
/// so none of their records holds), else whether every value is equal. What
/// reaches the block from above it, its flow key compares by computed value
/// at the next build (`FlowCx::claim`).
pub(super) fn recorded_pairs<'a, 'r>(
    old: &'a [Node],
    new: &'a [Node],
    records: &'r HashMap<u64, Rc<Record>>,
    runs: &dyn Fn(u64) -> bool,
    container: &mut dyn FnMut(&'a Element, &'a Element) -> Option<bool>,
    exact: bool,
    out: &mut Vec<Pair<'a, 'r>>,
) {
    if records.is_empty() {
        return;
    }
    let wanted = |id: u64| records.contains_key(&id) || runs(id);
    for (was, now) in pairs(old, new, &wanted) {
        if let Some(record) = records.get(&was.node_id) {
            out.push((record.as_ref(), was, now, exact));
        }
        if runs(was.node_id)
            && let Some(equal) = container(was, now)
        {
            let (a, b) = (was.children.as_slice(), now.children.as_slice());
            recorded_pairs(a, b, records, runs, container, equal, out);
        }
    }
}

/// The blocks of `old` and `new` with the same node id that `wanted` asks
/// for. Identical prefixes require no index; only the displaced wanted
/// blocks occupy the temporary table.
fn pairs<'a>(
    old: &'a [Node],
    new: &'a [Node],
    wanted: &dyn Fn(u64) -> bool,
) -> Vec<(&'a Element, &'a Element)> {
    let mut previous = old.iter().filter_map(block).peekable();
    let mut remaining: Option<HashMap<u64, Option<&Element>>> = None;
    let mut out = Vec::new();
    for next in new.iter().filter_map(block) {
        if remaining.is_none() && previous.peek().is_some_and(|o| o.node_id == next.node_id) {
            let Some(was) = previous.next() else { break };
            if wanted(was.node_id) {
                out.push((was, next));
            }
            continue;
        }
        let by_id = remaining.get_or_insert_with(|| {
            let mut map = HashMap::new();
            for was in previous.by_ref().filter(|e| wanted(e.node_id)) {
                // A repeated key cannot identify a displaced block.
                map.entry(was.node_id)
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some(was));
            }
            map
        });
        if let Some(was) = by_id.remove(&next.node_id).flatten() {
            out.push((was, next));
        }
    }
    out
}
