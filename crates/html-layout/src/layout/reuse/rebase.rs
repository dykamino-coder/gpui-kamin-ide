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
use crate::dom::{
    CascadedMemo, Element, Node, same_cascaded_box, same_cascaded_tree, same_document_order,
};
use crate::paint_path::Since;
use holders::{holder, holders};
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
    /// next build's comparison. `copied`: `new` is `old` restyled along
    /// copied paths (`restyle`), so the kept paragraphs and child lists stay
    /// for their keys to check; a rebuild drops them with the previous tree.
    pub(super) fn rebase_records(
        &self,
        old: &[Node],
        new: &[Node],
        restyled: Option<&[u64]>,
        copied: bool,
    ) {
        if self.patched.get() {
            return;
        }
        let at = std::time::Instant::now();
        self.reset_replays(!copied);
        crate::paint_path::add_since(&crate::paint_path::REBASE_RESET_NS, at);
        let ((was, a), (now, b)) = (flow_blocks(old), flow_blocks(new));
        let mut memo = CascadedMemo::default();
        // Unwrapped roots (`document::unwrap_document`) leave no root box on
        // either side: their values are folded into the blocks' cascades, and
        // a restyled `html`/`body` lies in no flow block, so `invalidated`
        // compares every block for it as for any element it cannot place.
        let unwrapped: [&Element; 0] = [];
        let known = match (&a, &b, restyled) {
            (Some(a), Some(b), Some(ids)) => invalidated(was, now, a, b, ids, &mut memo),
            (None, None, Some(ids)) => {
                invalidated(was, now, &unwrapped, &unwrapped, ids, &mut memo)
            }
            _ => None,
        };
        // A restyle whose elements all lie in flow blocks restyled no root box.
        // Its blocks may still change what follows them in document order
        // (counters, list numbers), so the blocks are compared all the same.
        let at = std::time::Instant::now();
        let confined = restyled.and_then(|ids| holders(now, ids));
        crate::paint_path::add_since(&crate::paint_path::REBASE_LOCATE_NS, at);
        let at = std::time::Instant::now();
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
                    let verdict = match pair {
                        Some(&(x, y)) => keep(
                            record.far.get(),
                            roots && same_cascaded_tree(x, y, false, &mut memo),
                            &|| same_cascaded_tree(x, y, true, &mut CascadedMemo::default()),
                        ),
                        None => keep(record.far.get(), roots, &|| true),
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
                if restyled.is_some() {
                    crate::paint_path::add(&crate::paint_path::REBASE_ALL, 1);
                    if a.is_none() || b.is_none() {
                        crate::why::note("paint_path.rebase_all", || "no flow blocks".into());
                    }
                }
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
                for (record, x, y) in holders::recorded_pairs(was, now, &records) {
                    let exact = roots && same_cascaded_tree(x, y, false, &mut memo);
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
        crate::paint_path::add_since(&crate::paint_path::REBASE_RETAIN_NS, at);
        let _tail = Since::new(&crate::paint_path::REBASE_TAIL_NS);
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
    memo: &mut CascadedMemo<'a>,
) -> Option<(Option<bool>, Blocks<'a>)> {
    let paired = |x: &[&Element], y: &[&Element]| {
        x.len() == y.len() && x.iter().zip(y).all(|(p, q)| p.node_id == q.node_id)
    };
    let all = |why: &str, id: u64| {
        crate::why::note("paint_path.rebase_all", || format!("{why} {id}"));
        None
    };
    if !paired(a, b) || was.len() != now.len() {
        return all("root boxes or blocks differ in number", 0);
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
        let found = std::time::Instant::now();
        let at = holder(now, id);
        crate::paint_path::add_since(&crate::paint_path::REBASE_LOCATE_NS, found);
        let Some(at) = at else {
            return all("in no flow block:", id);
        };
        let _compare = Since::new(&crate::paint_path::REBASE_COMPARE_NS);
        match (&was[at], &now[at]) {
            // A block may change what follows it in document order only
            // through its generated content and list items (CSS counters,
            // quotes and list numbers baked into later boxes): then every
            // block is compared. Other values, layout ones too, change the
            // block's own boxes, which its pair compares.
            (Node::Element(x), Node::Element(y))
                if x.node_id == y.node_id
                    && (same_cascaded_tree(x, y, true, memo) || same_document_order(x, y)) =>
            {
                blocks.insert(y.node_id, (x, y));
            }
            (Node::Element(x), Node::Element(y)) => {
                crate::why::note("paint_path.rebase_all", || {
                    crate::dom::document_order_difference(x, y).unwrap_or_default()
                });
                return all("a block changes the document order after it:", id);
            }
            _ => return all("a block is no element pair:", id),
        }
    }
    Some((Some(roots), blocks))
}
