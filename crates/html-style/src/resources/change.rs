//! Resource writes invalidate dependent documents; clean reads inspect one epoch.

use std::sync::{
    Arc, Mutex, Weak,
    atomic::{AtomicU64, Ordering},
};

#[derive(Clone, Default)]
pub(crate) struct ChangeStamp(Arc<State>);

#[derive(Default)]
struct State {
    epoch: AtomicU64,
    parents: Mutex<Vec<Weak<State>>>,
}

impl ChangeStamp {
    pub(crate) fn epoch(&self) -> u64 {
        self.0.epoch.load(Ordering::Acquire)
    }

    pub(crate) fn depend_on(&self, child: &Self) {
        if Arc::ptr_eq(&self.0, &child.0) {
            return;
        }
        let mut parents = child.0.parents.lock().unwrap();
        parents.retain(|parent| parent.strong_count() != 0);
        if !parents
            .iter()
            .any(|parent| parent.ptr_eq(&Arc::downgrade(&self.0)))
        {
            parents.push(Arc::downgrade(&self.0));
        }
    }

    pub(crate) fn changed(&self) {
        let mut pending = vec![self.0.clone()];
        let mut seen = std::collections::HashSet::new();
        while let Some(state) = pending.pop() {
            if !seen.insert(Arc::as_ptr(&state)) {
                continue;
            }
            state.epoch.fetch_add(1, Ordering::Release);
            pending.extend(
                state
                    .parents
                    .lock()
                    .unwrap()
                    .iter()
                    .filter_map(Weak::upgrade),
            );
        }
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        let own = ops.shallow(Arc::as_ptr(&self.0));
        if own == 0 {
            return 0;
        }
        let parents = self.0.parents.lock().unwrap();
        own + ops.buffer(parents.as_ptr(), parents.capacity())
    }
}
