//! The block records over a rebuild of the same source DOM (`Store::rebase`).
//!
//! A rebuild for a batch of attribute mutations knows the elements it
//! restyled (`dom::invalidation`): only those differ in their cascaded
//! values, so only their boxes are compared, and a block without one keeps
//! its record unseen (Gecko restyles and diffs only the elements its
//! invalidation reached, `RestyleManager::ProcessPostTraversal`). Paint-only
//! values of a restyled `html`/`body` reach every block as paint-only values:
//! the records are repainted in place, without a walk of either tree.

mod handover;
mod holders;
mod keys;
use super::{Store, flow_blocks};
use crate::dom::{CascadedMemo, Element, Node, same_cascaded_box, same_cascaded_tree};
use holders::{holders, path, recorded_pairs};
use keys::Roots;
use std::collections::HashMap;

impl Store {
    /// The document `old` was rebuilt as `new` from the same source DOM
    /// (`Document::apply`, same-shape `Document::update`): surviving node ids are
    /// the same. `restyled`: the elements the rebuild restyled, if known;
    /// otherwise each record's block is compared in the two trees by its
    /// cascaded values (`dom::same_cascaded_tree`: both computed from them
    /// under the root boxes, whose layout values the flow key compares). A
    /// kept record drops its source, a block of the previous frame tree,
    /// which then goes with the previous document, as for a fresh one,
    /// instead of living into the next build. A block is equal only if the
    /// `html`/`body` boxes cascade equal values too (their paint-only values
    /// reach it as its own); a block equal but for paint-only values keeps
    /// its record only if it was far from the screen (`Damage::Paint` stands
    /// only there). Replay records go (but see Store::rebase). After a
    /// patch since the last frame (`patch`), the records hold only by the
    /// next build's comparison.
    pub(super) fn rebase_records(&self, old: &[Node], new: &[Node], restyled: Option<&[u64]>) {
        if self.patched.get() {
            return;
        }
        // A replay record of a nested flow answers by its key and its source's
        // computed values (`ReplayRecord::fits`), as a content record does:
        // it holds over the rebuild. The root flow's keys hold the previous
        // `html`/`body` boxes, whose comparison is the rebuild's.
        let mut replays = self.replays.take();
        replays.retain(|_, r| r.nested());
        self.reset_replays();
        self.replays.replace(replays);
        let ((was, a), (now, b)) = (flow_blocks(old), flow_blocks(new));
        let mut memo = CascadedMemo::default();
        // The blocks whose children are nested flows (`nested`).
        let runs = |id| self.nested.runs(id);
        let known = match (&a, &b, restyled) {
            (Some(a), Some(b), Some(ids)) => invalidated(was, now, a, b, ids, &runs, &mut memo),
            _ => None,
        };
        // A restyle whose elements all lie in flow blocks restyled no root box.
        // Its blocks may still change what follows them in document order
        // (counters, list numbers), so the blocks are compared all the same.
        let confined = restyled.and_then(|ids| holders(now, ids, &runs));
        let mut records = self.records.take();
        let recorded = records.len();
        // What the root boxes' comparison tells the flow keys (`carry_keys`).
        let mut roots_seen = match (&a, &b) {
            (Some(_), Some(_)) => Roots::Differ,
            _ => Roots::Unknown,
        };
        let keep = |far: bool, exact: bool, layout: &dyn Fn() -> bool| match exact {
            true => Some(false),
            false => (far && layout()).then_some(true),
        };
        match known {
            Some((None, _)) => records.clear(),
            Some((Some(roots), blocks)) => {
                roots_seen = Roots::Equal(roots);
                records.retain(|id, record| {
                    // Most rebuilds restyle no block: no lookup per record then.
                    let pair = if blocks.is_empty() {
                        None
                    } else {
                        blocks.get(id)
                    };
                    // The root boxes reach the root flow's blocks; a nested
                    // flow's block, unrestyled here, answers for its children
                    // by its key (`FlowCx::claim`).
                    let above = roots || record.key.flow != 0;
                    let verdict = match pair {
                        Some(&(x, y)) => keep(
                            record.far.get(),
                            above && same_cascaded_tree(x, y, false, &mut memo),
                            &|| same_cascaded_tree(x, y, true, &mut CascadedMemo::default()),
                        ),
                        None => keep(record.far.get(), above, &|| true),
                    };
                    verdict
                        .inspect(|&repaint| {
                            record.rebased(repaint);
                            record.kept.set(false);
                        })
                        .is_some()
                })
            }
            None => {
                let roots = confined.is_some()
                    || match (&a, &b) {
                        (Some(a), Some(b)) => {
                            a.len() == b.len()
                                && a.iter()
                                    .zip(b)
                                    .all(|(&x, &y)| same_cascaded_box(x, y, false, &mut memo))
                        }
                        _ => false,
                    };
                if let (Some(a), Some(b)) = (&a, &b)
                    && (roots
                        || a.len() == b.len()
                            && a.iter()
                                .zip(b)
                                .all(|(&x, &y)| same_cascaded_box(x, y, true, &mut memo)))
                {
                    roots_seen = Roots::Equal(roots);
                }
                // A nested flow's block is compared by its cascaded values here
                // and by its computed ones, which its inherited values reach, by
                // the flow key at the next build (`FlowCx::claim`).
                let mut pairs = Vec::new();
                let mut container = |x, y| {
                    same_cascaded_box(x, y, true, &mut memo)
                        .then(|| same_cascaded_box(x, y, false, &mut memo))
                };
                recorded_pairs(was, now, &records, &runs, &mut container, roots, &mut pairs);
                for (record, x, y, above) in pairs {
                    let exact = above && same_cascaded_tree(x, y, false, &mut memo);
                    let repaint =
                        !exact && record.far.get() && same_cascaded_tree(x, y, true, &mut memo);
                    if exact || repaint {
                        record.rebased(repaint);
                    }
                }
                // A record not kept had no equal block and goes.
                records.retain(|_, r| r.kept.replace(false));
            }
        }
        // A block whose record the restyle dropped is built by the next frame;
        // recorded there it would hold its subtree only until the next such
        // restyle drops it again (Blink keeps no display items of an object
        // that needs paint until it is painted clean).
        self.rebased.set(true);
        self.carry_keys(roots_seen);
        // Only the restyled blocks are built bare; the others keep being recorded.
        match confined {
            Some(blocks) => self.restyled_blocks.set(blocks),
            None => {
                self.restyled_blocks.take();
                if records.len() < recorded {
                    self.restyled.set(true);
                }
            }
        }
        // The last frame wrapped blocks and none gave a record: the next would
        // wrap them again for nothing, so the run of restyles covers them.
        if records.is_empty() && self.tried() {
            self.restyled.set(true);
        }
        if records.is_empty() && (recorded > 0 || self.restyled.get()) {
            // No record holds: the store starts over as a fresh document's,
            // whose flow keys do not hold the previous `html`/`body` boxes.
            // With no record made or tried yet the key is carried instead:
            // the rebuild's own frame records the blocks, so that the first
            // restyle after a load already serves the second.
            self.start_over();
            return;
        }
        self.records.replace(records);
    }
}

/// Pairs of flow blocks of the two trees by node id.
type Blocks<'a> = HashMap<u64, (&'a Element, &'a Element)>;

/// The comparison by the restyled elements `ids` only: whether the root
/// boxes `a`/`b` (`html`, `body`) cascade equal values (`None`: not even
/// but for paint-only values), and the pairs of flow blocks that hold a
/// restyled element, by node id. `None`: a restyled element was not placed,
/// so every block is compared.
fn invalidated<'a>(
    was: &'a [Node],
    now: &'a [Node],
    a: &[&'a Element],
    b: &[&'a Element],
    ids: &[u64],
    runs: &dyn Fn(u64) -> bool,
    memo: &mut CascadedMemo<'a>,
) -> Option<(Option<bool>, Blocks<'a>)> {
    let paired = |x: &[&Element], y: &[&Element]| {
        x.len() == y.len() && x.iter().zip(y).all(|(p, q)| p.node_id == q.node_id)
    };
    if !paired(a, b) || was.len() != now.len() {
        return None;
    }
    let mut roots = true;
    let mut blocks = HashMap::new();
    for &id in ids {
        if let Some(at) = b.iter().position(|e| e.node_id == id) {
            if !same_cascaded_box(a[at], b[at], false, memo) {
                // Layout values of a root box reach every block: the flow key
                // differs, and no record holds.
                if !same_cascaded_box(a[at], b[at], true, memo) {
                    return Some((None, blocks));
                }
                roots = false;
            }
            continue;
        }
        // The blocks holding it in each flow: a record of any of them may
        // hold the restyled element.
        let path = path(now, id, runs)?;
        let mut level = was;
        for (depth, &(at, y)) in path.iter().enumerate() {
            match level.get(at) {
                // A block that differs in more than paint-only values may change
                // what follows it in document order (CSS counters and list numbers
                // baked into later boxes): then every block is compared. The
                // root flow's block covers the blocks below it.
                Some(Node::Element(x))
                    if x.node_id == y.node_id
                        && (depth > 0 || same_cascaded_tree(x, y, true, memo)) =>
                {
                    blocks.insert(y.node_id, (x, y));
                    level = x.children.as_slice();
                }
                _ => return None,
            }
        }
        // A restyled block of a nested flow reaches its children's layout as a
        // root box reaches the root flow's: they are compared under it
        // (`holders::recorded_pairs`).
        if runs(id) {
            return None;
        }
    }
    Some((Some(roots), blocks))
}
