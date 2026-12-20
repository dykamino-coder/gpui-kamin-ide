//! The pointer of a host as element states (`Document::sync_pointer`): the
//! element under the pointer is the node key the window's query finds in
//! this document's key space (`gpui::Window::element_at` over the entries
//! `paint::box_tree::styled` records), and the document hovers that element
//! (`set_hovered`) or, pressed, makes it active.

use super::{ApplyError, Document, RevisionStatus};
use markup5ever_rcdom::Handle;
use std::rc::Rc;

/// Characters of text `Document::pointed` keeps.
const TEXT: usize = 40;

/// An element under the pointer, as a session recording names it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PointedElement {
    /// Its node key in the document's pointer space.
    pub key: u64,
    pub tag: String,
    pub id: String,
    pub classes: String,
    pub role: String,
    /// The first `TEXT` characters of its text, white space collapsed.
    pub text: String,
}

/// Append the text under `node` to `out` until it holds `TEXT` characters.
fn first_text(node: &Handle, out: &mut String) {
    for child in node.children.borrow().iter() {
        if out.chars().count() >= TEXT {
            return;
        }
        match &child.data {
            markup5ever_rcdom::NodeData::Text { contents } => {
                for word in contents.borrow().split_whitespace() {
                    if !out.is_empty() {
                        out.push(' ');
                    }
                    out.extend(word.chars().take(TEXT.saturating_sub(out.chars().count())));
                }
            }
            // Text no one reads on the page is not the element's text.
            markup5ever_rcdom::NodeData::Element { name, .. }
                if !matches!(&*name.local, "head" | "script" | "style" | "template") =>
            {
                first_text(child, out)
            }
            _ => {}
        }
    }
}

impl Document {
    /// The key space of this document's hit entries (`gpui::Window::with_hit_space`).
    pub fn pointer_space(&self) -> u64 {
        self.state.values.element_states.space()
    }

    /// Hover the source element of the box the pointer is over: `key`, the
    /// node key the query found in this document's space (`pointer_space`);
    /// `Some(0)`: the pointer is over the document but no box, which is its
    /// document element (Blink `LayoutView::UpdateHitTestResult`); `None`:
    /// not over this document. `true` when the hovered element changed.
    pub fn sync_pointer(&mut self, key: Option<u64>) -> Result<bool, ApplyError> {
        if !self.pointer_stale(key) {
            return Ok(false);
        }
        use crate::paint_path::{POINTER_HOVER_NS, POINTER_KEYED_NS, add_since};
        let at = std::time::Instant::now();
        let key = self.pointer_key(key);
        let store = &self.state.values.element_states;
        let target = key.and_then(|id| self.state.values.traversal.element(id));
        add_since(&POINTER_KEYED_NS, at);
        store.hovered_key.set(key.unwrap_or(0));
        let was = store.hovered.replace(target.as_ref().map(Rc::downgrade));
        if was.as_ref().map(std::rc::Weak::as_ptr) == target.as_ref().map(Rc::as_ptr) {
            return Ok(false);
        }
        let at = std::time::Instant::now();
        let hovered = self.set_hovered(target.as_ref());
        add_since(&POINTER_HOVER_NS, at);
        hovered?;
        Ok(true)
    }

    /// The pointer is over a box (`key`, as `sync_pointer` takes it) of
    /// another element than the hovered one: a frame moved the content under
    /// a still pointer, and the next `sync_pointer` changes the hover. Keys
    /// are compared; no element is looked up. A document whose selectors
    /// read no pointer state holds no hover: nothing it paints depends on it.
    pub fn pointer_stale(&self, key: Option<u64>) -> bool {
        let store = &self.state.values.element_states;
        let pointer =
            crate::style::css::ElementState::HOVER.union(crate::style::css::ElementState::ACTIVE);
        if !store.read().intersects(pointer) {
            return false;
        }
        let gone = (store.hovered.borrow().as_ref()).is_some_and(|w| w.strong_count() == 0);
        gone || self.pointer_key(key).unwrap_or(0) != store.hovered_key.get()
    }

    /// The node key `key` (as `sync_pointer` takes it) names.
    fn pointer_key(&self, key: Option<u64>) -> Option<u64> {
        match key? {
            0 => {
                let dom = self.source_dom();
                let children = dom.children.borrow();
                let root = children
                    .iter()
                    .find(|n| matches!(n.data, markup5ever_rcdom::NodeData::Element { .. }));
                root.map(|n| n.key().packed())
            }
            key => Some(key),
        }
    }

    /// The element `key` (as `sync_pointer` takes it) names, as a session
    /// recording describes it: tag, id, classes, role and its first text.
    pub fn pointed(&self, key: u64) -> Option<PointedElement> {
        let key = self.pointer_key(Some(key))?;
        let node = self.state.values.traversal.element(key)?;
        let markup5ever_rcdom::NodeData::Element { name, attrs, .. } = &node.data else {
            return None;
        };
        let attr = |n: &str| {
            (attrs.borrow().iter())
                .find(|a| &*a.name.local == n)
                .map_or(String::new(), |a| a.value.to_string())
        };
        let mut text = String::new();
        first_text(&node, &mut text);
        Some(PointedElement {
            key,
            tag: name.local.to_string(),
            id: attr("id"),
            classes: attr("class"),
            role: attr("role"),
            text,
        })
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
