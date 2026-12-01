//! What the document keeps per flow beyond the root flow's key: the resets
//! scoped to one flow (`flow::claim`), the states of nested flows, and the
//! blocks whose far recording found them near.

use super::{FlowReuse, Store};

impl Store {
    /// The last far recording of block `node` failed (`far_near`).
    pub(super) fn far_near(&self, node: u64) -> bool {
        node != 0 && self.far_near.get().contains(&node)
    }

    pub(super) fn note_near(&self, node: u64) {
        let [a, b] = self.far_near.get();
        if node != 0 && a != node && b != node {
            self.far_near.set([node, a]);
        }
    }

    pub(super) fn forget_near(&self, node: u64) {
        let near = self.far_near.get().map(|n| if n == node { 0 } else { n });
        self.far_near.set(near);
    }

    /// The key of flow `owner` changed in more than its widths: no record of
    /// its children holds. A change of the root flow's key reaches every
    /// nested key (`FlowKey::outer`), so it drops every record.
    pub(super) fn reset_flow(&self, owner: u64, root: bool) {
        if root {
            return self.reset();
        }
        let mut records = self.records.take();
        records.retain(|_, r| r.key.owner != owner);
        self.records.replace(records);
    }

    /// Block `node` painted across the whole screen interest in its last
    /// skip wrap (`spanning`), so no whole record of it outlives a scroll
    /// past the interest, or it hosted a flow the last build claimed: its
    /// subtree is reused child by child (`FlowCx::seat`).
    pub(super) fn rebuilt_whole(&self, node: u64) -> bool {
        let nested = self.nested.take();
        let hosted = nested.contains_key(&node);
        self.nested.set(nested);
        let spanning = self.spanning.take();
        let spans = spanning.contains(&node);
        self.spanning.set(spanning);
        hosted || spans
    }

    /// Only the nested flows the finished build claimed keep their state: a
    /// flow left unbuilt starts over when its owner is built again.
    pub(super) fn keep_nested(&self, mut claimed: Vec<u64>) {
        claimed.sort_unstable();
        let mut flows = self.nested.take();
        flows.retain(|owner, _| claimed.binary_search(owner).is_ok());
        self.nested.set(flows);
    }
}

impl FlowReuse {
    /// The key of flow `owner` changed outside its widths: no replay or far
    /// record of its children holds, in the store or in this build's far
    /// state (`FlowReuse::far`), which a nested flow's claim may find taken.
    /// Far records are marked, not removed: the slots of this build's claims
    /// name records by place, and the build's end drops unclaimed records.
    pub(super) fn reset_flow_replays(&self, owner: u64, root: bool) {
        if root {
            return self.store.reset_replays(true);
        }
        let mut replays = self.store.replays.take();
        replays.retain(|_, r| r.key.as_ref().is_none_or(|k| k.owner != owner));
        self.store.replays.replace(replays);
        for cell in [&self.far, &self.store.far] {
            if let Some(far) = cell.take() {
                far.records
                    .iter()
                    .filter(|r| r.flow == owner)
                    .for_each(|r| r.stale.set(true));
                cell.set(Some(far));
            }
        }
    }
}
