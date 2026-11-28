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
use std::collections::HashMap;
use std::rc::Rc;

/// A container its flow builds now as a nested flow (`FlowCx::descend`).
struct Descend {
    node: u64,
    parent: Rc<FlowKey>,
    container: Element,
    settled: bool,
    recolour: bool,
    /// A float of the parent flow came before the container.
    floats: bool,
}

/// The nested flows of a build.
#[derive(Default)]
pub(crate) struct Nested {
    descend: Cell<Option<Descend>>,
    /// The keys of this build's nested flows, for the next build (`Store::nested`).
    keys: RefCell<HashMap<u64, Rc<FlowKey>>>,
}

impl FlowCx {
    /// Block `e` of this flow is built as a nested flow: a block container that
    /// is neither a far candidate nor recorded for replay (both take it whole),
    /// after no float of this flow.
    pub(crate) fn descend(&self, e: &Element, mark: &Mark) {
        let nested = &self.reuse.nested;
        if mark.far || mark.replay {
            return;
        }
        let style = e.style.used();
        let block = matches!(style.reset_box_layout.display, None | Some(Display::Block))
            && style.reset_positioned.position.is_none()
            && style.reset_box_layout.float.is_none_or(|f| f == 0);
        // After a float of this flow the nested flow starts after it too: far
        // blocks only, each below the float's horizon (`far::edge`).
        if !block || self.reuse.horizons.blind() || e.node_id == 0 {
            return;
        }
        nested.descend.set(Some(Descend {
            node: e.node_id,
            parent: self.key.clone(),
            container: box_only(e),
            settled: self.settled_outside_widths,
            recolour: self.recolour,
            floats: self.floats.get(),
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
        self.nested
            .keys
            .borrow_mut()
            .insert(descend.node, key.clone());
        Some(FlowCx {
            reuse: self.clone(),
            key,
            floats: Cell::new(descend.floats),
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

    /// Whether the content record of box `owner` (`content`) gives way to its
    /// nested flow: the container is built as one (`FlowCx::descend`), its width
    /// follows the outside one (`follows`) and this build changes the width, so
    /// a content record would not be kept. Otherwise the content record stays and
    /// the container is built without a nested flow: at the same width it
    /// replays the whole content, which no far record does.
    pub(in crate::layout::reuse) fn nested_content(
        &self,
        boxes: &crate::document::boxes::BoxTree,
        owner: BoxId,
        follows: bool,
    ) -> bool {
        let descend = self.nested.descend.take();
        let building = descend
            .as_ref()
            .is_some_and(|d| boxes.box_of(d.node) == Some(owner));
        let nested = building && follows && self.resized.get();
        if !building || nested {
            self.nested.descend.set(descend);
        }
        nested
    }
    /// The keys of the nested flows of a build of the root flow are the next build's.
    pub(in crate::layout::reuse) fn finish_nested(&self) {
        if self.claimed.get() {
            self.store.nested.replace(self.nested.keys.take());
        }
    }
}
