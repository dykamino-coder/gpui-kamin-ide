//! KaminIDE patch: the layout cache use of this thread's layout passes, for
//! the host's frame journal. A count is a plain thread-local add per lookup;
//! the host reads the totals and keeps their differences.

use core::cell::Cell;

/// Cache lookups of [`TaffyTree`](super::TaffyTree) nodes since the thread
/// started, by node kind.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CacheLookups {
    /// Lookups of leaves (nodes without children) answered by the cache:
    /// their measure function did not run.
    pub leaf_hits: u64,
    /// Lookups of leaves the cache did not answer.
    pub leaf_misses: u64,
    /// Lookups of nodes with children answered by the cache.
    pub parent_hits: u64,
    /// Lookups of nodes with children the cache did not answer.
    pub parent_misses: u64,
}

std::thread_local! {
    static LOOKUPS: Cell<CacheLookups> = const {
        Cell::new(CacheLookups { leaf_hits: 0, leaf_misses: 0, parent_hits: 0, parent_misses: 0 })
    };
}

/// The cache lookups of this thread so far.
pub fn cache_lookups() -> CacheLookups {
    LOOKUPS.with(Cell::get)
}

/// Count one cache lookup.
pub(super) fn note_lookup(leaf: bool, hit: bool) {
    LOOKUPS.with(|cell| {
        let mut n = cell.get();
        match (leaf, hit) {
            (true, true) => n.leaf_hits += 1,
            (true, false) => n.leaf_misses += 1,
            (false, true) => n.parent_hits += 1,
            (false, false) => n.parent_misses += 1,
        }
        cell.set(n);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_lookup_counts_by_node_kind_and_answer() {
        let before = super::cache_lookups();
        super::note_lookup(true, true);
        super::note_lookup(false, false);
        let after = super::cache_lookups();
        assert_eq!(after.leaf_hits - before.leaf_hits, 1);
        assert_eq!(after.parent_misses - before.parent_misses, 1);
        assert_eq!(after.leaf_misses, before.leaf_misses);
        assert_eq!(after.parent_hits, before.parent_hits);
    }
}
