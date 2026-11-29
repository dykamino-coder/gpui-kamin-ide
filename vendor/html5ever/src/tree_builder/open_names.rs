//! KaminIDE patch: the local names of the open HTML elements.
//!
//! A scope query for a name answers `false` at once when no open HTML element
//! has that name; otherwise it scans the stack as the specification says. Every
//! block start tag asks whether a `p` is in button scope, so without this the
//! scan passed all ancestors and parsing a deep document cost depth squared.

use super::{Admission, ElemName, TreeBuilder, TreeSink};
use crate::LocalName;
use markup5ever::ns;
use std::cell::RefCell;
use std::collections::HashMap;

/// How many open HTML elements have each local name.
#[derive(Default)]
pub(super) struct OpenNames(RefCell<HashMap<LocalName, usize>>);

impl<H: Clone, S: TreeSink<Handle = H>, A: Admission<S>> TreeBuilder<H, S, A> {
    pub(super) fn note_opened(&self, elem: &H) {
        let name = self.sink.elem_name(elem);
        if *name.ns() == ns!(html) {
            *self
                .open_names
                .0
                .borrow_mut()
                .entry(name.local_name().clone())
                .or_default() += 1;
        }
    }

    pub(super) fn note_closed(&self, elem: &H) {
        let name = self.sink.elem_name(elem);
        if *name.ns() != ns!(html) {
            return;
        }
        let mut names = self.open_names.0.borrow_mut();
        if let Some(count) = names.get_mut(name.local_name()) {
            *count -= 1;
            if *count == 0 {
                names.remove(name.local_name());
            }
        }
    }

    /// Whether any open HTML element has this local name.
    pub(super) fn html_name_open(&self, name: &LocalName) -> bool {
        self.open_names.0.borrow().contains_key(name)
    }

    /// Close the open elements above `len`.
    pub(super) fn truncate_open(&self, len: usize) {
        let removed: Vec<H> = self.open_elems.borrow_mut().drain(len..).collect();
        for elem in &removed {
            self.note_closed(elem);
        }
    }

    pub(super) fn forget_open_names(&self) {
        self.open_names.0.borrow_mut().clear();
    }
}
