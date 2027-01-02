//! A frame discovers embedded inputs during tree construction, layout and
//! deferred paint. Registering an input is distinct from changing it.

use super::DocumentValues;
use std::rc::Rc;
use std::sync::atomic::Ordering;

#[derive(Default)]
pub(super) struct Watch {
    sealed: bool,
    /// Only documents with mutable URLs need another loader query on replay.
    pub(super) poll: Vec<Rc<DocumentValues>>,
}

impl DocumentValues {
    /// Start with the children already built. Later probes extend the same
    /// watch, including when a descendant discovers another document.
    pub fn track_child_inputs(&self) {
        let mut watch = Watch::default();
        for child in self.observed_children() {
            self.subscribe(child, &mut watch);
        }
        self.readiness.watch.replace(Some(watch));
    }

    /// After paint no further registrations belong to the recorded frame.
    pub fn seal_child_inputs(&self) {
        if let Some(watch) = self.readiness.watch.borrow_mut().as_mut() {
            watch.sealed = true;
        }
    }

    /// Join a child discovered while building the frame. A new embedding
    /// after publication changes the set of inputs of the recorded tree.
    pub fn observe_child(&self, child: Rc<DocumentValues>) {
        let owner = self.readiness.observer.borrow().upgrade();
        let root = owner.as_deref().unwrap_or(self);
        let mut active = root.readiness.watch.borrow_mut();
        if let Some(watch) = active.as_mut() {
            if watch.sealed {
                root.readiness.embedded.fetch_add(1, Ordering::Relaxed);
                *active = None;
            } else {
                root.subscribe(child.clone(), watch);
            }
        }
        self.readiness.children.borrow_mut().push(child);
    }

    fn subscribe(&self, child: Rc<DocumentValues>, watch: &mut Watch) {
        let previous = child.readiness.observer.replace(self.this.clone());
        if let Some(old) = previous.upgrade()
            && !std::ptr::eq(old.as_ref(), self)
        {
            old.readiness.embedded.fetch_add(1, Ordering::Relaxed);
        }
        for nested in child.observed_children() {
            self.subscribe(nested, watch);
        }
        let mutable = child
            .images
            .borrow_mut()
            .observe_changes(&self.readiness.embedded);
        if mutable {
            watch.poll.push(child);
        }
    }
}
