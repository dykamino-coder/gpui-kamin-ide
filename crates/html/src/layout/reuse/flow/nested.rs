//! Nested flows: the block children of a block of a flow, recorded and replayed
//! like the root flow's own (`FlowCx`).
//!
//! A block of the root flow that cannot be laid out again from its kept nodes
//! as a whole (a table or a positioned box somewhere inside, `far_replayable`)
//! is built, and without a flow of its own every block below it was built too:
//! a page whose content sits in one such block got no far block at all. Such a
//! block is a container whose children are again blocks of a flow: their far
//! records and replays fit the next build when the container's flow has the
//! same inputs outside the widths. The flow's key is the container's parent
//! key with the container's box and its children's constraints (`FlowKey`
//! with a `parent`), so the decision for a nested block is the decision for a
//! root block under the whole chain of boxes above it. This is LayoutNG's
//! cache per box, not per root: every `LayoutBox` keeps its result and a
//! clean child is laid out again only for a new constraint space.
//!
//! A nested flow records far blocks and replays only: its skip records
//! (`Record`) stay with the root flow, whose store answers by one key.

use super::super::{FlowKey, FlowReuse, key::box_only};
use super::{FlowCx, Mark};
use crate::dom::{BoxId, Element};
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Display};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// A container its flow builds now as a nested flow (`FlowCx::descend`).
struct Descend {
    node: u64,
    parent: Rc<FlowKey>,
    container: Element,
    settled: bool,
    recolour: bool,
}

/// The nested flows of a build.
#[derive(Default)]
pub(crate) struct Nested {
    descend: Cell<Option<Descend>>,
    /// The boxes of the containers whose flows this build claimed.
    containers: RefCell<HashSet<BoxId>>,
    /// Their keys, for the next build (`Store::nested`).
    keys: RefCell<HashMap<u64, Rc<FlowKey>>>,
}

impl FlowCx {
    /// Block `e` is built as a nested flow: a block container of this flow
    /// that is neither a far candidate nor recorded for replay (both take it
    /// whole), after no float of this flow.
    pub(crate) fn descend(&self, e: &Element, mark: &Mark) {
        let style = e.style.used();
        let block = matches!(style.reset_box_layout.display, None | Some(Display::Block))
            && style.reset_positioned.position.is_none()
            && style.reset_box_layout.float.is_none_or(|f| f == 0);
        if !block || mark.far || mark.replay || self.floats.get() || e.node_id == 0 {
            return;
        }
        self.reuse.nested.descend.set(Some(Descend {
            node: e.node_id,
            parent: self.key.clone(),
            container: box_only(e),
            settled: self.settled_outside_widths,
            recolour: self.recolour,
        }));
    }

    /// The build of a block is over: a nested flow not claimed by it is not
    /// claimed by a later one.
    pub(crate) fn ascend(&self) {
        self.reuse.nested.descend.take();
    }
}

impl FlowReuse {
    /// The nested flow of container `inherited`, if its flow builds it now
    /// (`FlowCx::descend`).
    pub(super) fn claim_nested(
        self: &Rc<Self>,
        inherited: &BoxStyle,
        opts: &RenderOpts,
    ) -> Option<FlowCx> {
        let descend = self.nested.descend.take()?;
        if descend.node != inherited.self_node {
            self.nested.descend.set(Some(descend));
            return None;
        }
        let cx = &opts.cx;
        let key = Rc::new(FlowKey {
            root: opts.root_style(),
            html: None,
            body: Some(descend.container),
            constraints: cx.constraints.clone(),
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            fonts: cx.doc().values.font_generation(),
            parent: Some(descend.parent),
        });
        let last = self.store.nested.borrow().get(&descend.node).cloned();
        let settled = descend.settled
            && last.is_some_and(|last| last.same_outside_widths(&key) && last.same_paint(&key));
        crate::work::add!(NestedFlows, 1);
        if settled {
            crate::work::add!(NestedFlowsSettled, 1);
        }
        if let Some(id) = cx.doc().boxes.borrow().box_of(descend.node) {
            self.nested.containers.borrow_mut().insert(id);
        }
        self.nested
            .keys
            .borrow_mut()
            .insert(descend.node, key.clone());
        Some(FlowCx {
            reuse: self.clone(),
            key,
            floats: Cell::new(false),
            settled: false,
            resized: false,
            edges: false,
            settled_outside_widths: settled,
            warm: false,
            restyled: self.store.restyled.get(),
            recolour: descend.recolour,
            nested: true,
        })
    }

    /// A content record of box `owner` under `parent` would wrap a block of a
    /// nested flow (or its container, being built as one): the flow records
    /// those blocks itself, as the root flow does its own.
    pub(in crate::layout::reuse) fn in_nested_flow(
        &self,
        boxes: &crate::document::boxes::BoxTree,
        owner: BoxId,
        parent: BoxId,
    ) -> bool {
        let pending = self.nested.descend.take();
        let building = pending
            .as_ref()
            .is_some_and(|d| boxes.box_of(d.node) == Some(owner));
        self.nested.descend.set(pending);
        building || self.nested.containers.borrow().contains(&parent)
    }

    /// The keys of the nested flows of a build of the root flow are the next build's.
    pub(in crate::layout::reuse) fn finish_nested(&self) {
        if self.claimed.get() {
            self.store.nested.replace(self.nested.keys.take());
        }
    }
}
