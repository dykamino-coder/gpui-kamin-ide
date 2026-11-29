//! The pointer of a host as element states (`Document::sync_pointer`): the
//! frontmost hitbox under the pointer names a node of a document by its key
//! in that document's key space (`gpui::HitOwner`), and the document hovers
//! that element (`set_hovered`) or, pressed, makes it active.

use super::{ApplyError, Document, RevisionStatus};
use markup5ever_rcdom::Handle;
use std::rc::Rc;

impl Document {
    /// Hover the source element of the box the pointer is over: `owner`,
    /// what the frontmost named hitbox under it names
    /// (`gpui::Window::hovered_owner`, set by `paint::box_tree::styled`);
    /// `None`, or a box of another document: no box of this one. `true` when
    /// the hovered element changed.
    pub fn sync_pointer(&mut self, owner: Option<gpui::HitOwner>) -> Result<bool, ApplyError> {
        if !self.pointer_stale(owner) {
            return Ok(false);
        }
        let key = self.own_key(owner);
        let store = &self.state.values.element_states;
        let target = key.and_then(|id| store.keyed(id, &self.source_dom(), self.key));
        store.hovered_key.set(key.unwrap_or(0));
        let was = store.hovered.replace(target.as_ref().map(Rc::downgrade));
        if was.as_ref().map(std::rc::Weak::as_ptr) == target.as_ref().map(Rc::as_ptr) {
            return Ok(false);
        }
        self.set_hovered(target.as_ref())?;
        Ok(true)
    }

    /// The pointer is over a box (`owner`, as `sync_pointer` takes it) of
    /// another element than the hovered one: a frame moved the content under
    /// a still pointer, and the next `sync_pointer` changes the hover. Keys
    /// are compared; no element is looked up.
    pub fn pointer_stale(&self, owner: Option<gpui::HitOwner>) -> bool {
        let store = &self.state.values.element_states;
        let gone = (store.hovered.borrow().as_ref()).is_some_and(|w| w.strong_count() == 0);
        gone || self.own_key(owner).unwrap_or(0) != store.hovered_key.get()
    }

    /// The node key `owner` names in this document's key space.
    fn own_key(&self, owner: Option<gpui::HitOwner>) -> Option<u64> {
        let space = self.state.values.element_states.space();
        owner
            .filter(|o| o.space == space && o.key != 0)
            .map(|o| o.key)
    }
    fn hovered_now(&self) -> Option<Handle> {
        let held = self.state.values.element_states.hovered.borrow().clone();
        held.as_ref().and_then(std::rc::Weak::upgrade)
    }

    /// The pointer is pressed (`true`) or released over the hovered element:
    /// it and its ancestors are active (selectors-4 §9.3).
    pub fn press_pointer(&mut self, down: bool) -> Result<bool, ApplyError> {
        let target = self.hovered_now().filter(|_| down);
        let report = self.set_active(target.as_ref())?;
        Ok(!matches!(report.status, RevisionStatus::Unchanged))
    }
}
