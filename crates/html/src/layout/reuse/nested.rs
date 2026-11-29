//! Nested flows: a block child of a flow that is built (near the screen, not
//! replayed or stood in for) runs the flow's reuse over its own children
//! (`FlowCx`), so its far children are laid out from their kept layout
//! subtrees (`far`) and its settled ones replayed or stood in for, as the
//! root flow's are. Blink keeps layout results and culls paint per box at any
//! depth (`LayoutBox::CachedLayoutResult`, `BoxFragmentPainter`); with the
//! root flow alone, every child of a page-wide wrapper (`body > main`) was
//! built at every width.
//!
//! A nested flow keys its children by its block's box style and constraints
//! (`FlowKey::container`); its state between builds (`FlowState`) is kept by
//! the block's node, and a key change drops or narrows only its own records
//! (`FlowKey::flow`). The block's widths are definite in its constraints, so
//! the key holds the widths its children are laid out in.

use super::{FlowKey, FlowReuse, Store};
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

/// A flow's state between builds.
#[derive(Default)]
pub(super) struct FlowState {
    /// The key of the last build: records are made only while it holds.
    pub(super) last: RefCell<Option<Rc<FlowKey>>>,
    /// The key before `last`: a second build of one frame compares with it.
    pub(super) prev: RefCell<Option<Rc<FlowKey>>>,
    /// The last build's key equalled the one before.
    pub(super) settled: Cell<bool>,
    /// The first build of the frame found the flow warm (`FlowCx::warm`).
    pub(super) warm: Cell<bool>,
    /// The build of the document (`Flows::builds`) that last claimed it.
    seen: Cell<u64>,
}

/// The nested flows of one document, by block node.
#[derive(Default)]
pub(crate) struct Flows {
    map: RefCell<HashMap<u64, Rc<FlowState>>>,
    /// Builds of the document so far (claims of its root flow, `tick`):
    /// frames replayed without a build leave the states as they are.
    builds: Cell<u64>,
    /// `builds` at the last pruning.
    pruned: Cell<u64>,
}

impl Flows {
    /// A build of the document claimed its root flow.
    pub(super) fn tick(&self) {
        self.builds.set(self.builds.get() + 1);
    }

    /// The state of the flow of block `node`; states no build claimed for
    /// two builds go (their blocks left the screen or the document).
    fn state(&self, node: u64) -> Rc<FlowState> {
        let builds = self.builds.get();
        // The map changes whole, with no borrow held over the states.
        let mut map = self.map.take();
        if self.pruned.replace(builds) != builds {
            map.retain(|_, s| s.seen.get().saturating_add(2) >= builds);
        }
        let state = map.entry(node).or_default().clone();
        self.map.replace(map);
        state.seen.set(builds);
        state
    }

    /// No nested flow state holds (`Store::start_over`, a rebuild that
    /// found the root boxes different in layout values).
    pub(super) fn clear(&self) {
        self.map.take();
    }

    /// The children of block `node` ran as a nested flow lately: a rebuild
    /// pairs them with their records (`rebase`).
    pub(super) fn runs(&self, node: u64) -> bool {
        self.map.borrow().contains_key(&node)
    }

    /// Over a rebuild: the key before the last served only a second build
    /// of one frame; the last compares its block's box style by value.
    pub(super) fn carry(&self) {
        for state in self.map.borrow().values() {
            state.prev.take();
        }
    }
}

/// The nested flows of one build.
#[derive(Default)]
pub(super) struct BuildFlows {
    /// The child a flow is building (`FlowCx::mark`).
    pub(super) child: Cell<u64>,
    /// The blocks whose children this build runs as nested flows.
    claimed: RefCell<Vec<u64>>,
}

impl BuildFlows {
    /// Block `node`'s children are a nested flow of this build.
    pub(super) fn holds(&self, node: u64) -> bool {
        self.claimed.borrow().contains(&node)
    }
}

impl FlowReuse {
    /// Box `parent` is the block of a nested flow of this build: its
    /// children's content is the flow's, not a content record's (`content`).
    pub(super) fn under_nested(
        &self,
        parent: crate::dom::BoxId,
        boxes: &crate::document::boxes::BoxTree,
    ) -> bool {
        let claimed = self.nested.claimed.borrow();
        claimed.iter().any(|&n| boxes.box_of(n) == Some(parent))
    }

    /// The state of a nested flow for the children of block `inherited`: a
    /// direct child of a flow of this build that the flow builds (`mark`), a
    /// block container in normal flow without its own scrolling, columns,
    /// transform or float, with definite widths.
    pub(super) fn nested_state(
        &self,
        inherited: &BoxStyle,
        opts: &RenderOpts,
    ) -> Option<Rc<FlowState>> {
        use crate::style::computed::{Display, Position};
        let node = inherited.self_node;
        let layout = &inherited.reset_box_layout;
        let eligible = self.claimed.get()
            && node != 0
            && self.nested.child.get() == node
            && matches!(layout.display, None | Some(Display::Block))
            && layout.overflow_x.is_none()
            && layout.overflow_y.is_none()
            && layout.float.is_none_or(|f| f == 0)
            && matches!(
                inherited.reset_positioned.position,
                None | Some(Position::Static)
            )
            && inherited.reset_transforms.transform.is_none()
            && inherited.reset_transforms.translate.is_none()
            && inherited.reset_fragmentation.column_count.is_none()
            && inherited.reset_fragmentation.column_width.is_none()
            && opts.cx.constraints.key_widths().1.is_some()
            && !self.nested.holds(node);
        if !eligible {
            return None;
        }
        super::push(&self.nested.claimed, node);
        Some(self.store.nested.state(node))
    }
}

impl Store {
    /// The flow `flow` changed in more than its width: its records go.
    pub(super) fn reset_flow(&self, flow: u64) {
        // Records hold styles: the map changes whole, with no `&mut` on them.
        let mut records = self.records.take();
        records.retain(|_, r| r.key.flow != flow);
        self.records.replace(records);
    }
}
