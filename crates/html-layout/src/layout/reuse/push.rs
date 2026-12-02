//! Appending to a list held in a cell without holding its borrow.

use std::cell::{Cell, RefCell};

/// Append to the list in a cell without holding its borrow.
pub(super) fn push_cell<T>(cell: &Cell<Vec<T>>, value: T) {
    let mut all = cell.take();
    all.push(value);
    cell.set(all);
}

pub(super) fn push<T>(cell: &RefCell<Vec<T>>, value: T) {
    let mut all = cell.take();
    all.push(value);
    cell.replace(all);
}
