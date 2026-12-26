//! The built elements by node key: the pointer names its element by the key
//! of a hit entry, which only a built box records, so the build indexes the
//! elements as it records them (Blink keeps its hover target by node,
//! `Document::hover_element_`, not by a search of the tree).

use super::TraversalState;
use markup5ever_rcdom::Handle;
use std::rc::{Rc, Weak};

/// Pointer keys that named no built element (`TraversalState::element`):
/// the DevTools journal's `keyed_misses`.
pub static KEYED_MISSES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

impl TraversalState {
    /// Index the element a walk builds by its node key.
    pub(super) fn index_element(&self, handle: &Handle) {
        self.keys
            .borrow_mut()
            .insert(handle.key().packed(), Rc::downgrade(handle));
    }

    /// The live built element of node key `key`; `None` (counted as
    /// `KEYED_MISSES`) for a key no build of this revision indexed: the node
    /// was removed, or it has no box.
    pub fn element(&self, key: u64) -> Option<Handle> {
        let found = self.keys.borrow().get(&key).and_then(Weak::upgrade);
        let found = found.filter(|n| n.key().packed() == key);
        if found.is_none() {
            KEYED_MISSES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        found
    }

    /// Drop the index entries of elements no longer alive once they make up
    /// half of it: subtree rebuilds index their elements again.
    pub(super) fn prune_keys(&self) {
        let mut keys = self.keys.borrow_mut();
        if keys.len() > 2 * self.elements.borrow().len() + 64 {
            keys.retain(|_, n| n.strong_count() > 0);
        }
    }
}
