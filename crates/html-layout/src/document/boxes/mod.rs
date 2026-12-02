//! The document's box tree: stable slots and the mutable links between them.
//!
//! The input Vec<Node> still serves as the preparation adapter. The arena keeps no snapshots of it:
//! a publication changes the existing records, and a removal bumps the slot generation.

mod adapter;
mod arena;
mod by_node;
test_pub_mod! { mod epochs; }
pub(crate) use epochs::Epochs;
mod finish;
mod flows;
pub(crate) use finish::MixedText;
#[cfg(feature = "heap-report")]
mod heap;
pub mod inline;
#[cfg(test)]
mod key_tests;
mod level;
mod links;
mod publish;
mod reuse;
test_pub_mod! { mod source; }
#[cfg(test)]
mod source_tests;
mod sources;
pub mod used;

use crate::dom::{BoxId, Node};
use arena::Arena;
use source::Source;

#[test_pub(fields(parent, first, next, source, origin, epochs))]
pub struct BoxRecord {
    pub(crate) parent: BoxId,
    pub(crate) first: BoxId,
    pub(crate) next: BoxId,
    source: u64,
    origin: Source,
    pub inline: Option<inline::InlineContent>,
    prepared: Option<Box<finish::Prepared>>,
    /// Publication numbers at which the layout inputs changed.
    pub(crate) epochs: Epochs,
    /// The contribution to the ancestor's intrinsic sizes does not depend on the content.
    external: bool,
    /// The box sizes its children from all their intrinsic contributions
    /// (table, flex, grid): a child's width follows its siblings' content.
    distributes: bool,
    /// The retained layout result of the box; layout owns it.
    layout_slot: Option<Box<crate::layout::retained::LayoutSlot>>,
}

#[derive(Default)]
#[test_pub(fields(arena, first, epoch, clock))]
pub struct BoxTree {
    arena: Arena,
    flows: flows::Flows,
    /// The first box of each keyed source element (`Element::node_id`):
    /// layout finds its box in O(1); fragment copies share it.
    by_node: by_node::ByNode,
    first: BoxId,
    epoch: u64,
    /// Publication number for the layout epochs (`Epochs`).
    clock: u32,
    finished: Option<(u64, crate::text::inline::normalization::Inputs)>,
    /// The flows the last publication walked, until a frame prepares them.
    visited: finish::Visited,
    /// Used styles derived from computed ones, shared by the boxes of one style.
    pub used: used::UsedStyles,
}

impl BoxTree {
    pub fn is_empty(&self) -> bool {
        !self.first.is_some()
    }

    /// The one mutable entry to a document's box tree. Used styles in it are
    /// shared values (`used`): no caller reaches a `Computed` through it.
    pub fn edit(tree: &std::cell::RefCell<Self>) -> std::cell::RefMut<'_, Self> {
        tree.borrow_mut()
    }

    /// The box of the source element with key `node_id` (its first fragment).
    pub fn box_of(&self, node_id: u64) -> Option<BoxId> {
        self.by_node.get(node_id)
    }

    pub fn get(&self, id: BoxId) -> Option<&BoxRecord> {
        self.arena.get(id)
    }

    /// Live boxes without walking the adapter tree Element/Children.
    /// The slot order is not the document order: first/next give it.
    #[test_pub]
    pub(crate) fn iter(&self) -> impl Iterator<Item = (BoxId, &BoxRecord)> {
        self.arena.iter()
    }

    /// DevTools `why`: the live boxes, the boxes holding a layout result and
    /// those whose result has line fragments.
    pub fn census(&self) -> [usize; 3] {
        let mut out = [0; 3];
        for (_, record) in self.arena.iter() {
            out[0] += 1;
            if let Some(slot) = &record.layout_slot {
                out[1] += 1;
                out[2] += usize::from(slot.inline.is_some());
            }
        }
        out
    }

    /// Publish an accepted input of the same shape.
    /// The source is given by the DOM NodeKey, the synthetic role apart from it.
    #[cfg(any(test, feature = "engine-test-support"))]
    #[test_pub]
    fn publish(&mut self, nodes: &[Node]) {
        self.publish_sources(nodes, &[]);
    }

    /// `previous`: the input of the previous publication, still alive: the layout epochs
    /// are set by it; without it every box counts as changed.
    pub fn publish_document(
        &mut self,
        nodes: &[Node],
        previous: Option<&[Node]>,
        values: &crate::values::DocumentValues,
    ) {
        let text = values.traversal.text_keys();
        let element = |id| Some(crate::dom::NodeKey::from_packed(id));
        let keys = publish::Keys {
            text: &text,
            element: &element,
        };
        self.publish_keyed(nodes, previous, &keys);
    }

    #[cfg(any(test, feature = "engine-test-support"))]
    fn publish_sources(&mut self, nodes: &[Node], text_keys: &[crate::dom::NodeKey]) {
        let element = |id| Some(crate::dom::NodeKey::from_packed(id));
        let keys = publish::Keys {
            text: text_keys,
            element: &element,
        };
        self.publish_keyed(nodes, None, &keys);
    }

    /// A full change of shape before persistent DOM keys exist: the old box keys
    /// are invalidated, and the slots get new generations.
    pub fn replace(&mut self, nodes: &[Node], values: &crate::values::DocumentValues) {
        let ids: Vec<_> = self.iter().map(|(id, _)| id).collect();
        for id in ids {
            self.arena.remove(id);
        }
        self.first = BoxId::NONE;
        self.by_node.clear();
        self.flows.clear();
        self.publish_document(nodes, None, values);
    }
}
