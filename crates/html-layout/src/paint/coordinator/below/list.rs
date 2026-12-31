//! A list that elements of a frame share; no borrow outlives an edit of it.

use std::cell::Cell;

pub(super) struct List<T>(Cell<Vec<T>>);

impl<T> Default for List<T> {
    fn default() -> Self {
        Self(Cell::default())
    }
}

impl<T> List<T> {
    /// `f` must not reach the list itself: it finds it empty.
    pub(super) fn edit<R>(&self, f: impl FnOnce(&mut Vec<T>) -> R) -> R {
        let mut list = self.0.take();
        let result = f(&mut list);
        self.0.set(list);
        result
    }

    pub(super) fn push(&self, item: T) {
        self.edit(|list| list.push(item));
    }

    pub(super) fn pop(&self) {
        self.edit(|list| list.pop());
    }

    pub(super) fn len(&self) -> usize {
        self.edit(|list| list.len())
    }

    pub(super) fn take(&self) -> Vec<T> {
        self.0.take()
    }
}

impl<T: Clone> List<T> {
    pub(super) fn last(&self) -> Option<T> {
        self.edit(|list| list.last().cloned())
    }
}
